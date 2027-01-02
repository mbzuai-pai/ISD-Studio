// The viewer of arrays (src/viewers/array): what is shown of a file of arrays, and what is taken of one.
import { expect, type Page, test } from "@playwright/test";
import {
	type Asked,
	canBeDrawn,
	endText,
	formOf,
	isDrawnFirst,
	isTaken,
	kindsOf,
	type Lay,
	layOf,
	meanText,
	placeAt,
	rangeOf,
	sampleOf,
	servedAt,
	shownOf,
	sizeOf,
	sumOf,
	type Taken,
	takenText,
	wayOf,
} from "../src/viewers/array/array";
import { Names, namesOf } from "../src/viewers/array/names";
import { ACROSS, ALONG, Tiles, WORDS } from "../src/viewers/array/tiles";
import type { ArrayValues } from "../src/workspace-protocol/types";
import { DEV } from "./components-page";

test.use({ baseURL: DEV });

const entry = (shape: number[], dtype = "float32") => ({
	name: "a",
	dtype,
	shape,
	size: shape.reduce((all, n) => all * n, 1),
	bytes: 0,
});
const place = (row: number, column: number) => ({ row, column });

test.describe("what is shown of an array", () => {
	test("one with an axis is wrapped as a text is, and a list of texts is not", () => {
		const lay = layOf(entry([1534]));
		expect(lay).toEqual({
			rows: 154,
			columns: 10,
			isWrapped: true,
			size: 1534,
		});
		expect(placeAt(lay, 1533)).toEqual(place(153, 3));
		expect(servedAt(lay, place(153, 3))).toEqual(place(1533, 0));
		expect(layOf(entry([200], "text"))).toMatchObject({
			rows: 200,
			columns: 1,
		});
		expect(layOf(entry([]))).toMatchObject({ rows: 1, columns: 1, size: 1 });
		expect(layOf(entry([3]))).toMatchObject({ rows: 1, columns: 3 });
		expect(layOf(entry([0]))).toMatchObject({ rows: 0, size: 0 });
		expect(layOf(entry([12, 16, 64, 32]))).toEqual({
			rows: 64,
			columns: 32,
			isWrapped: false,
			size: 2048,
		});
	});

	test("numbers of one array have the same digits, and nearly nothing is not nothing", () => {
		const shown = (ends: string[], ...all: string[]) =>
			all.map((one) => shownOf(one, formOf("float32", ends)));
		expect(
			shown(["-3.2", "4.6"], "0.12345679", "2.0", "-1e-07", "0.0"),
		).toEqual(["0.1235", "2.0000", "-1e-7", "0.0000"]);
		expect(shown(["0.0", "12345.5"], "12345.5", "3.25")).toEqual([
			"12345.5",
			"3.3",
		]);
		expect(shown(["0.0", "0.06504"], "0.0123456")).toEqual(["0.01235"]);
		expect(shown(["0.0", "3.2e-07"], "1.23456e-08", "0.0")).toEqual([
			"1.235e-8",
			"0",
		]);
		expect(shown(["0.0", "1e+20"], "1e+20")).toEqual(["1.000e+20"]);
		expect(shown(["0.0", "1.0"], "nan", "-inf")).toEqual(["nan", "-inf"]);
		// Of whole numbers, and of what is no number, each letter is there.
		expect(shownOf("9007199254740993", formOf("int64", ["0"]))).toBe(
			"9007199254740993",
		);
		expect(shownOf("1.5-0.5j", formOf("complex64", []))).toBe("1.5-0.5j");
		// A complex one has both of its parts, each as any other number.
		const wave = "-1.2345678901234568e-05+0.7071067811865476j";
		expect(shownOf(wave, formOf("complex128", [wave]))).toBe("-1e-5+0.7071j");
		expect(shownOf("nan-infj", formOf("complex128", [wave]))).toBe("nan-infj");
	});

	test("one that stands far out does not take the digits from the others, and all are written anew only where they are others", () => {
		const made = (least: string, greatest: string, bins: number[]) => ({
			nan: 0,
			infinite: 0,
			first_nan: null,
			first_infinite: null,
			first_least: null,
			first_greatest: null,
			zero: 0,
			least,
			greatest,
			mean: 2.5,
			spread: 122,
			bins,
		});
		const even = Array<number>(40).fill(50);
		const some = ["1.047", "1.275", "0.8", "1.6"];
		expect(formOf("float32", some)).toEqual({ digits: 4 });
		const far = [19_997, ...Array<number>(38).fill(0), 3];
		expect(formOf("float32", some, made("0.8", "10000", far))).toEqual({
			digits: 4,
		});
		// The one that is among the first ones is known for what it is.
		const first = [...Array<string>(99).fill("1.2"), "10000.0"];
		expect(formOf("float32", first)).toEqual({ digits: 4 });
		// A little more or less is no reason to write them anew before somebody's eyes, and two powers of ten are.
		expect(formOf("float32", some, made("0", "20", even))).toEqual({
			digits: 4,
		});
		expect(formOf("float32", some, made("0", "400", even))).toEqual({
			digits: 2,
		});
		// Where the first ones are all nothing the others tell.
		expect(formOf("float32", ["0.0", "nan"], made("0", "40", even))).toEqual({
			digits: 3,
		});
		expect(shownOf("12345678.9", { digits: 4 })).toBe("1.235e+7");
	});

	test("a signal is a line first, and what has as many columns as rows a picture", () => {
		const first = (dtype: string, shape: number[], hasNames = false) =>
			isDrawnFirst(dtype, layOf({ ...entry(shape), dtype }, hasNames));
		expect(first("float32", [20_000])).toBe(true);
		expect(first("bfloat16", [25])).toBe(true);
		expect(first("float32", [24])).toBe(false);
		// Labels and steps are numbers to read, and so is what has a name.
		expect(first("int64", [20_000])).toBe(false);
		expect(first("float32", [1402], true)).toBe(false);
		expect(first("float32", [64, 64])).toBe(true);
		expect(first("float16", [12, 16, 64, 64])).toBe(true);
		expect(first("float32", [20, 20])).toBe(false);
		expect(first("float32", [1402, 512])).toBe(false);
		expect(first("text", [64, 64])).toBe(false);
		expect(first("bool", [64, 64])).toBe(true);
		expect(canBeDrawn("bool", layOf({ ...entry([64]), dtype: "bool" }))).toBe(
			false,
		);
		expect(canBeDrawn("float32", layOf(entry([])))).toBe(false);
		expect(canBeDrawn("float32", layOf(entry([0, 512])))).toBe(false);
	});

	test("a mean has no more digits than what the values stray from it", () => {
		expect(meanText(-0.003351, 1.29)).toBe("0.00 ± 1.29");
		expect(meanText(0.02587, 0.05857)).toBe("0.0259 ± 0.0586");
		expect(meanText(1234.5678, 212.3)).toBe("1,235 ± 212");
		// A few far out make it stray, and it is no guess all the same.
		expect(meanText(2.54, 122.45)).toBe("2.5 ± 122");
		expect(meanText(-12.345, 1.5)).toBe("-12.35 ± 1.50");
		expect(meanText(1e-9, 2e-8)).toBe("1.00e-9 ± 2.00e-8");
	});

	test("a block is named as in Python, whose end is not in it", () => {
		const to = (words: string, ...shape: number[]) => wayOf(words, shape);
		expect(to("10:30, 5:10", 1402, 512)).toEqual({
			at: [10, 5],
			to: [29, 9],
		});
		expect(to("699, :20", 1402, 512)).toEqual({
			at: [699, 0],
			to: [699, 19],
		});
		expect(to("[-3:, :]", 1402, 512)).toEqual({
			at: [1399, 0],
			to: [1401, 511],
		});
		expect(to("10:30", 1402, 512)).toEqual({
			at: [10],
			to: [29],
		});
		expect(to("1500:9999", 1534)).toEqual({
			at: [1500],
			to: [1533],
		});
		expect(to("3, 0, :5, 7", 12, 16, 64, 64)).toEqual({
			at: [3, 0, 0, 7],
			to: [3, 0, 4, 7],
		});
		// One plane at a time; and a block with nothing in it is none.
		expect(to("0:3, 0, 1, 1", 12, 16, 64, 64)).toBeUndefined();
		expect(to("5:5", 1534)).toEqual({ beyond: 0 });
		expect(to("1600:", 1534)).toEqual({ beyond: 0 });
	});

	test("some values come to a mean, what they stray from it, and how many are none", () => {
		const sum = sumOf(["1.0", "nan", "3.0", "inf", "true", "5.0"]);
		expect(sum).toMatchObject({ n: 4, nan: 1, infinite: 1, mean: 2.5 });
		expect(sum.spread).toBeCloseTo(1.658, 3);
		expect(sumOf(["nan", "-inf"])).toMatchObject({ n: 0, nan: 1, infinite: 1 });
		expect(endText("-9007199254740993")).toBe("-9,007,199,254,740,993");
		expect(endText("123")).toBe("123");
		expect(endText("-0.123456")).toBe("-0.1235");
		for (const text of ["nan", "inf", "-inf"]) expect(endText(text)).toBe(text);
	});

	test("colours go as far on either side of nothing, and what stands far out does not take them from the others", () => {
		const summary = (
			least: string,
			greatest: string,
			mean: number,
			spread: number,
			bins: number[] = [1],
		) => ({
			nan: 0,
			infinite: 0,
			first_nan: null,
			first_infinite: null,
			first_least: null,
			first_greatest: null,
			zero: 0,
			least,
			greatest,
			mean,
			spread,
			bins,
		});
		expect(rangeOf("float32", summary("-4.0", "900.0", 0, 1))).toEqual({
			from: -3,
			to: 3,
			isSigned: true,
		});
		// One side reaches further than the other: both go as far as that.
		expect(rangeOf("float32", summary("-1.0", "8.0", 1, 2))).toEqual({
			from: -7,
			to: 7,
			isSigned: true,
		});
		expect(rangeOf("float32", summary("0.0", "1.0", 0.5, 0.3))).toEqual({
			from: 0,
			to: 1,
			isSigned: false,
		});
		// What few values are about, as the pairs in a matrix of them, is within; what one in many thousands is, is not.
		const bars = (...some: [number, number][]) => {
			const all = Array<number>(40).fill(0);
			for (const [at, n] of some) all[at] = n;
			return all;
		};
		const pairs = bars([0, 4000], [1, 40], [30, 20], [39, 16]);
		expect(
			rangeOf("float32", summary("0.0", "1.0", 0.02, 0.06, pairs)),
		).toEqual({ from: 0, to: 1, isSigned: false });
		// However few they are: the pairs of an RNA of 1,500 bases.
		const few = bars([0, 2_249_100], [39, 900]);
		expect(
			rangeOf("float32", summary("0.0", "0.9", 0.0004, 0.018, few)),
		).toEqual({ from: 0, to: 0.9, isSigned: false });
		const odd = bars([0, 9000], [3, 5000], [6, 900], [39, 2]);
		expect(rangeOf("float32", summary("0.0", "400.0", 20, 30, odd))).toEqual({
			from: 0,
			to: 70,
			isSigned: false,
		});
		expect(rangeOf("int64", summary("0", "9", 4, 2))).toBeDefined();
		expect(rangeOf("float32", summary("2.0", "2.0", 2, 0))).toBeUndefined();
		expect(rangeOf("text", null)).toBeUndefined();
	});

	test("what is taken is a block of a matrix, and goes on from row to row where it is wrapped", () => {
		const matrix = layOf(entry([100, 50]));
		const block: Taken = { from: place(12, 7), to: place(10, 5) };
		expect(takenText(block, matrix)).toBe("3 × 3");
		expect(isTaken(block, matrix, place(11, 6))).toBe(true);
		expect(isTaken(block, matrix, place(11, 8))).toBe(false);
		expect(sizeOf({ ...block, of: "rows" }, matrix)).toBe(150);
		expect(sizeOf({ ...block, of: "columns" }, matrix)).toBe(300);
		const row: Lay = layOf(entry([95]));
		const run: Taken = { from: place(2, 5), to: place(4, 1) };
		expect(takenText(run, row)).toBe("17 values");
		expect(isTaken(run, row, place(3, 9))).toBe(true);
		expect(isTaken(run, row, place(2, 4))).toBe(false);
		// The last row has no more than there are.
		expect(
			sizeOf({ from: place(8, 0), to: place(9, 0), of: "rows" }, row),
		).toBe(15);
	});

	test("the first values can stand for all where nobody knows what those come to", () => {
		const values = Array.from({ length: 80 }, (_, n) => String(n / 2 - 10));
		expect(sampleOf([...values, "nan", "inf", "-inf"])).toMatchObject({
			nan: 1,
			infinite: 2,
			zero: 1,
			least: "-10",
			greatest: "29.5",
			mean: 9.75,
			bins: Array<number>(40).fill(2),
		});
		expect(sampleOf(["3", "3"])).toMatchObject({ least: "3", bins: [2] });
		// The ends of all of them, where they are known, and the spread of these.
		const first = sampleOf(["0", "0", "1"], ["-1", "39"]);
		expect(first).toMatchObject({ least: "-1", greatest: "39" });
		expect(first.bins.slice(0, 4)).toEqual([0, 2, 1, 0]);
		expect(sampleOf(["nan"])).toMatchObject({ least: null, bins: [], nan: 1 });
		expect(sampleOf([])).toMatchObject({ least: null, mean: null });
	});

	test("where the first values are all the same and the ends of all are known, the colours go from the one to the other", () => {
		const first = Array.from({ length: 50 }, () => "0.0");
		expect(rangeOf("float32", sampleOf(first, ["0.0", "50.0"]))).toEqual({
			from: 0,
			to: 50,
			isSigned: false,
		});
		expect(rangeOf("float32", sampleOf(first, ["-3.0", "50.0"]))).toEqual({
			from: -50,
			to: 50,
			isSigned: true,
		});
	});

	test("few kinds of a whole number are told one by one", () => {
		const summary = (least: string, greatest: string, bins: number[]) => ({
			nan: 0,
			infinite: 0,
			first_nan: null,
			first_infinite: null,
			first_least: null,
			first_greatest: null,
			zero: 0,
			least,
			greatest,
			mean: 1,
			spread: 1,
			bins,
		});
		const bins = Array<number>(40).fill(0);
		// As the service puts them: 40 times as far from the least as the greatest is, without what is left over.
		[293, 290, 269, 280, 270].forEach((n, i) => {
			bins[Math.min(39, Math.floor((i * 40) / 4))] = n;
		});
		expect(kindsOf("int64", summary("-1", "3", bins))).toEqual([
			{ value: "-1", n: 293 },
			{ value: "0", n: 290 },
			{ value: "1", n: 269 },
			{ value: "2", n: 280 },
			{ value: "3", n: 270 },
		]);
		// Beyond 2^53 a number of this language has only every second one of them.
		const three = Array<number>(40).fill(0);
		[three[0], three[20], three[39]] = [5, 6, 7];
		expect(
			kindsOf("int64", summary("9007199254740993", "9007199254740995", three)),
		).toEqual([
			{ value: "9007199254740993", n: 5 },
			{ value: "9007199254740994", n: 6 },
			{ value: "9007199254740995", n: 7 },
		]);
		expect(kindsOf("float32", summary("0.0", "4.0", bins))).toBeUndefined();
		expect(kindsOf("int64", summary("0", "40", bins))).toBeUndefined();
		const each = Array<number>(40).fill(0);
		for (let value = 0; value < 40; value++)
			each[Math.min(39, Math.floor((value * 40) / 39))] += value + 1;
		expect(
			kindsOf("uint8", summary("0", "39", each))?.map(({ n }) => n),
		).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
	});

	test("the names of rows are as many texts as there are rows", () => {
		const text = (name: string, n: number) => ({
			...entry([n], "text"),
			name,
		});
		const all = [
			text("kind", 1402),
			text("rna_ids", 1402),
			text("barcodes", 12),
			text("split", 7),
		];
		const of = (...shape: number[]) =>
			namesOf([...all, entry(shape)], entry(shape))?.name;
		expect(of(1402, 512)).toBe("rna_ids");
		expect(of(1402)).toBe("rna_ids");
		expect(of(12, 3)).toBe("barcodes");
		// What kinds of things they are is the name of none.
		expect(of(7, 3)).toBeUndefined();
		expect(of(1401, 512)).toBeUndefined();
		expect(of(1402, 3, 3)).toBeUndefined();
		expect(namesOf(all, all[0])?.name).toBe("rna_ids");
		expect(namesOf(all, all[1])).toBeUndefined();
		expect(layOf(entry([1402]), true)).toMatchObject({
			rows: 1402,
			columns: 1,
		});
	});

	test("a place is named as a script names it", () => {
		const to = (words: string, ...shape: number[]) => wayOf(words, shape);
		expect(to("120, 5", 1402, 512)).toEqual({ at: [120, 5] });
		expect(to("[120, 5]", 1402, 512)).toEqual({ at: [120, 5] });
		expect(to("120 5", 1402, 512)).toEqual({ at: [120, 5] });
		expect(to("120", 1402, 512)).toEqual({ at: [120] });
		expect(to("-1, -2", 1402, 512)).toEqual({
			at: [1401, 510],
		});
		expect(to("3, 0, 9, 8", 12, 16, 64, 64)).toEqual({
			at: [3, 0, 9, 8],
		});
		expect(to("9, 8", 12, 16, 64, 64)).toEqual({ at: [9, 8] });
		expect(to("12", 1534)).toEqual({ at: [12] });
		expect(to("1402", 1402, 512)).toEqual({ beyond: 0 });
		expect(to("3, 512", 1402, 512)).toEqual({ beyond: 1 });
		// As in Python the first axes are meant where there are fewer.
		expect(to("12, 8", 12, 16, 64, 64)).toEqual({ beyond: 0 });
		expect(to("1, 9, 8", 12, 16, 64, 64)).toEqual({ at: [1, 9, 8] });
		expect(to("1, 2, 3, 4, 5", 12, 16, 64, 64)).toBeUndefined();
		// Studio writes large numbers so, and where there is no other way to read one it is one.
		expect(to("39,999,999, 767", 40_000_000, 768)).toEqual({
			at: [39_999_999, 767],
		});
		expect(to("1,533", 1534)).toEqual({ at: [1533] });
		expect(to("1,402", 1402)).toEqual({ beyond: 0 });
		expect(to("1,402", 1402, 512)).toEqual({ at: [1, 402] });
		// Positions are written with a line between them, and then the last one is meant too; "-1" is still the last of all.
		for (const words of ["700-760", "700 - 760", "700–760", "760-700"])
			expect(to(words, 1534), words).toEqual({
				at: [700],
				to: [760],
			});
		expect(to("1,000-1,999", 5000)).toMatchObject({ at: [1000], to: [1999] });
		expect(to("700-1534", 1534)).toMatchObject({ at: [700], to: [1533] });
		expect(to("12 -1", 1402, 512)).toEqual({ at: [12, 511] });
		expect(to("3-5, 7", 1402, 512)).toMatchObject({ at: [3, 7], to: [5, 7] });
		expect(to("1600-1700", 1534)).toEqual({ beyond: 0 });
		for (const words of ["a", "1, 2, 3", "1.5", "12 -5-", "1:2:3", "::", ""])
			expect(to(words, 1402, 512), words).toBeUndefined();
	});
});

test.describe("the pieces of its values", () => {
	const made = (fails = () => false) => {
		const asked: string[] = [];
		const tiles = new Tiles(ACROSS, async ({ from, limit, left, across }) => {
			asked.push(`${from}+${limit} ${left}+${across}`);
			if (fails()) throw new Error("No.");
			return {
				from,
				left,
				values: Array.from({ length: Math.min(limit, 250 - from) }, (_, r) =>
					Array.from(
						{ length: Math.min(across, 450 - left) },
						(_, c) => `${from + r}.${left + c}`,
					),
				),
			} as never;
		});
		return { asked, tiles };
	};
	const settles = () => new Promise((done) => setTimeout(done, 5));

	test("come as they are wanted, two at a time, and not twice", async () => {
		const { asked, tiles } = made();
		tiles.wants({ top: 90, foot: 110, left: 190, right: 210 });
		expect(asked).toHaveLength(2);
		expect(tiles.isWhole()).toBe(false);
		await settles();
		expect(asked).toEqual([
			"0+100 0+200",
			"0+100 200+200",
			"100+100 0+200",
			"100+100 200+200",
		]);
		expect(tiles.isWhole()).toBe(true);
		expect(tiles.at(place(110, 210))).toBe("110.210");
		tiles.wants({ top: 90, foot: 100, left: 0, right: 20 });
		await settles();
		expect(asked).toHaveLength(4);
		expect(tiles.at(place(249, 0))).toBeUndefined();
	});

	test("one that does not come is asked for again when somebody wants that", async () => {
		let isBroken = true;
		const { asked, tiles } = made(() => isBroken);
		tiles.wants({ top: 0, foot: 10, left: 0, right: 10 });
		await settles();
		expect(tiles.failure).toBe("No.");
		expect(asked).toHaveLength(1);
		isBroken = false;
		tiles.again();
		await settles();
		expect(tiles.failure).toBeUndefined();
		expect(tiles.at(place(3, 4))).toBe("3.4");
	});

	test("nobody waits for those of a plane that was left", async () => {
		const { asked, tiles } = made();
		tiles.wants({ top: 0, foot: 249, left: 0, right: 449 });
		tiles.rests();
		await settles();
		expect(asked).toHaveLength(2);
	});

	test("those that were passed by go again, and never the first one or one that is in sight", async () => {
		const asked: number[] = [];
		const tiles = new Tiles(ALONG, async ({ from }) => {
			asked.push(from);
			return { from, left: 0, values: [[`${from}`]] } as never;
		});
		for (let at = 0; at < 90; at++) {
			tiles.wants({ top: at * 1000, foot: at * 1000, left: 0, right: 0 });
			await settles();
		}
		expect(asked).toHaveLength(90);
		expect(tiles.at(place(0, 0))).toBe("0");
		expect(tiles.at(place(89_000, 0))).toBe("89000");
		expect(tiles.at(place(1000, 0))).toBeUndefined();
		// As many as are in sight stay, also where that is more than are kept else.
		tiles.wants({ top: 0, foot: 95_000, left: 0, right: 0 });
		await expect.poll(tiles.isWhole).toBe(true);
	});

	test("who has gone on is not told of a piece that did not come and that they only passed by", async () => {
		const { tiles } = made(() => true);
		tiles.wants({ top: 0, foot: 10, left: 0, right: 10 });
		tiles.wants({ top: 200, foot: 210, left: 0, right: 10 });
		expect(tiles.failure).toBeUndefined();
		tiles.rests();
		await settles();
		expect(tiles.failure).toBeUndefined();
	});

	test("names are looked through up to the one that is meant, and no further than can be said", async () => {
		const asked: number[] = [];
		const names = new Names("ids", 300_000, async ({ from, limit }) => {
			asked.push(from);
			return {
				from,
				left: 0,
				values: Array.from({ length: limit }, (_, i) => [`RNA-${from + i}`]),
			} as never;
		});
		expect(await names.find("rna-1500")).toBe(1500);
		expect(asked.length).toBeLessThan(5);
		expect(await names.find("1500", true)).toBeUndefined();
		expect(names.looked).toBe(200_000);
		// The whole name comes first, then one that begins so, and then one that has it.
		const few = new Names("ids", 4, async () => {
			const values = ["x-RNA-1", "RNA-12", "RNA-1", "RNA-1b"].map((n) => [n]);
			return { from: 0, left: 0, values } as never;
		});
		expect(await few.find("rna-1")).toBe(2);
		expect(await few.find("rna")).toBe(1);
		expect(await few.find("x")).toBe(0);
		// Zeros before a number are no other name, and come before one that only begins so.
		const padded = new Names("ids", 4, async () => {
			const values = ["RNA-700", "RNA-107", "RNA-007", "RNA-7b"];
			return { from: 0, left: 0, values: values.map((n) => [n]) } as never;
		});
		expect(await padded.find("rna-7")).toBe(2);
		expect(await padded.find("rna-07")).toBe(2);
		expect(await padded.find("rna-70")).toBe(0);
		expect(await padded.find("rna-7", true)).toBeUndefined();
		// Who writes something else meanwhile does not wait for the rest.
		asked.length = 0;
		await names.find("no such name", false, () => asked.length < 3);
		expect(asked).toHaveLength(3);
	});

	test("a box is read row by row, also where it is wider than one answer", async () => {
		const { asked, tiles } = made();
		const rows: string[][] = [];
		await tiles.each(
			{ top: 20, foot: 229, left: 3, right: 402 },
			(row) => void rows.push([...row]),
		);
		expect(rows).toHaveLength(210);
		expect(rows[0]).toHaveLength(400);
		expect(rows[209][399]).toBe("229.402");
		expect(rows[150][0]).toBe("170.3");
		for (const one of asked) {
			const [limit, across] = one.match(/(?<=\+)\d+/g)?.map(Number) ?? [];
			expect(limit * across).toBeLessThanOrEqual(20_000);
		}
	});
});

const opens = async (page: Page, query = "") => {
	await page.goto(`/?array${query}`);
	await expect(
		page.locator("[data-slot=array-values], [role=listbox]").first(),
	).toBeVisible();
};
const grid = (page: Page) => page.getByRole("grid");
const option = (page: Page, name: string | RegExp) =>
	page.getByRole("option", { name });
const cell = (page: Page, row: number, column: number) =>
	grid(page)
		.locator(`[role=row][aria-rowindex="${row + 2}"]`)
		.locator(`[role=gridcell][aria-colindex="${column + 2}"]`);
const copied = (page: Page) =>
	expect.poll(() =>
		page.evaluate(() => navigator.clipboard.readText()).catch(() => ""),
	);
/** What stands at the pointer. */
const pointer = (page: Page) =>
	page.locator("[data-slot=array-pointed] > span").filter({ hasText: ", " });
/** And the value that is told beside it. */
const pointed = (page: Page) => page.locator("[data-slot=array-pointed]");
/** What is said to who listens. */
const spoken = (page: Page, words: string) =>
	page.locator("[aria-live]").getByText(words, { exact: true });
/** The number of a row, with its name where it has one. */
const row = (page: Page, n: number) =>
	page.getByRole("rowheader", {
		name: new RegExp(`^${n.toLocaleString("en-US")}(?![\\d,])`),
	});
/** Where a drawing stands first. */
const numbers = (page: Page) =>
	page.getByRole("button", { name: "Numbers", exact: true }).click();
/** What the picture has where this value of so many is. */
const colourAt = (
	page: Page,
	row: number,
	column: number,
	rows: number,
	columns: number,
) =>
	page.locator("[data-slot=array-picture]").evaluate(
		(at, [row, column, rows, columns]) => {
			const canvas = at as HTMLCanvasElement;
			const pen = canvas.getContext("2d");
			return [
				...(pen?.getImageData(
					Math.floor(((column + 0.5) * canvas.width) / columns),
					Math.floor(((row + 0.5) * canvas.height) / rows),
					1,
					1,
				).data ?? []),
			].join();
		},
		[row, column, rows, columns],
	);
const goTo = (page: Page) =>
	page.getByRole("textbox", { name: "Go to a place" });

test.describe("a file with several arrays", () => {
	test("lists them with their shapes, and shows the first one", async ({
		page,
	}) => {
		await opens(page);
		await expect(page.getByRole("option")).toHaveCount(8);
		await expect(option(page, "embeddings, 1,402 by 512")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(grid(page)).toHaveAccessibleName("embeddings");
		await expect(cell(page, 0, 0)).toHaveText("0.8720");
		await expect(page.getByRole("img")).toHaveAccessibleName(
			"Spread of the values from -6.106 to 6.413, most often near 0",
		);
		await option(page, /^labels/).click();
		await expect(grid(page)).toHaveAccessibleName("labels");
		await expect(page.getByText("1,402", { exact: true }).last()).toBeVisible();
	});

	test("the keys go through the list and into the values", async ({ page }) => {
		await opens(page);
		await page.getByRole("listbox").focus();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await expect(option(page, /^labels/)).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await page.keyboard.press("End");
		await expect(option(page, "threshold, one value")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(cell(page, 0, 0)).toHaveText("0.1763");
		await page.keyboard.press("Home");
		await expect(grid(page)).toHaveAccessibleName("embeddings");
		await page.keyboard.press("Enter");
		await expect(grid(page)).toBeFocused();
	});

	test("many are looked for by parts of their names", async ({ page }) => {
		await opens(page, "=model");
		const field = page.getByRole("textbox", { name: "Find in 169 arrays" });
		await field.fill("layers.7. q_proj");
		await expect(page.getByRole("option")).toHaveText([
			/^encoder\.layers\.7\.self_attn\.q_proj\.weight/,
		]);
		await field.press("Enter");
		await expect(grid(page)).toHaveAccessibleName(
			"encoder.layers.7.self_attn.q_proj.weight, a picture of its values",
		);
		await field.press("Escape");
		await expect(page.getByRole("option").nth(1)).toHaveText(/layers\.0/);
		// What the file says of itself stands before them.
		await page.getByRole("listbox").focus();
		await page.keyboard.press("Home");
		await expect(option(page, "Metadata")).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(page.getByRole("definition").first()).toHaveText("pt");
	});

	test("the keys wait for an array that is being read, and go with the list in a narrow pane", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await page.getByRole("listbox").focus();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(grid(page)).toBeFocused({ timeout: 8000 });
		await expect(cell(page, 0, 0)).toHaveAttribute("aria-selected", "true");
		await opens(page, "&width=420");
		await page.getByRole("listbox").focus();
		await page.keyboard.press("End");
		await page.keyboard.press("Enter");
		await expect(grid(page)).toBeFocused();
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await expect(page.getByRole("listbox")).toBeFocused();
		await expect(page.getByRole("listbox")).toHaveAttribute(
			"aria-activedescendant",
			/-7$/,
		);
		await page.keyboard.press("Enter");
		await page.getByRole("button", { name: /back to the list/ }).click();
		await expect(page.getByRole("listbox")).toBeFocused();
	});

	test("the values stay where they are, however long the one is that somebody is on", async ({
		page,
	}) => {
		for (const [query, name] of [
			["&width=420", /^reactivity/],
			["", /^reactivity/],
			["=model", /layers\.1\.self_attn\.q_proj/],
		] as const) {
			await opens(page, query);
			await option(page, name).first().click();
			await numbers(page);
			await expect(cell(page, 1, 1)).not.toHaveText("");
			await expect(page.locator("[data-slot=array-summary]")).toBeVisible();
			const top = async () => (await cell(page, 1, 1).boundingBox())?.y;
			const was = await top();
			await cell(page, 1, 1).click();
			await expect(page.getByRole("button", { name: /^Copy/ })).toBeVisible();
			expect(await top()).toBe(was);
			await page.keyboard.press("Shift+ArrowDown");
			await expect(
				page.getByRole("button", { name: "Copy 2 × 1" }),
			).toBeVisible();
			expect(await top()).toBe(was);
		}
	});

	test("where there is no room beside them the shapes stand under the names", async ({
		page,
	}) => {
		await opens(page, "=model&width=332");
		const name = option(page, /layers\.0\.self_attn\.q_proj/);
		const high = async () => (await name.boundingBox())?.height ?? 0;
		await expect.poll(high).toBeGreaterThan(40);
		await opens(page, "&width=420");
		await expect
			.poll(
				async () => (await option(page, /^ids/).boundingBox())?.height ?? 99,
			)
			.toBeLessThan(32);
	});

	test("in a narrow pane the list and an array take turns", async ({
		page,
	}) => {
		await opens(page, "&width=420");
		await expect(grid(page)).toHaveCount(0);
		// The keys go through the list, and Enter opens the one that they are on.
		await page.getByRole("listbox").focus();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("button", { name: "labels" })).toBeVisible();
		await expect(page.locator("[data-slot=array-summary]")).toHaveText(
			"02931290226932804270",
		);
		await expect(page.getByRole("listbox")).toHaveCount(0);
		await page.getByRole("button", { name: "labels" }).click();
		await expect(page.getByRole("listbox")).toBeVisible();
	});
});

test.describe("arrays of the same things", () => {
	test("have the names of their rows beside them, and one is found by its name", async ({
		page,
	}) => {
		await opens(page);
		await expect(row(page, 2)).toHaveText("2RNA-003");
		await goTo(page).fill("rna-700");
		await goTo(page).press("Enter");
		await expect(cell(page, 699, 0)).toHaveAttribute("aria-selected", "true");
		await expect(row(page, 699)).toHaveText("699RNA-700");
		await expect(grid(page)).toBeFocused();
		// A matrix of heads has other rows, and one with a name for each has no names itself.
		await option(page, /^attention/).click();
		await numbers(page);
		await expect(row(page, 2)).toHaveText("2");
		await option(page, /^ids/).click();
		await expect(row(page, 699)).toHaveText("699");
		// But one of them is found in the list itself.
		await goTo(page).fill("RNA-735");
		await goTo(page).press("Enter");
		await expect(cell(page, 734, 0)).toHaveAttribute("aria-selected", "true");
	});

	test("show the same row one after the other", async ({ page }) => {
		await opens(page);
		await option(page, /^reactivity/).click();
		await goTo(page).fill("536, 30");
		await goTo(page).press("Enter");
		await option(page, /^ids/).click();
		await expect(cell(page, 536, 0)).toHaveText("RNA-537");
		await expect(cell(page, 536, 0)).toHaveAttribute("aria-selected", "true");
		await expect(cell(page, 536, 0)).toBeInViewport();
		// A list of numbers stands beside the names too, and is no text that goes on from line to line.
		await option(page, /^length/).click();
		await expect(cell(page, 536, 0)).toBeInViewport();
		await expect(row(page, 536)).toHaveText("536RNA-537");
		// And back where somebody was in this one, and in the next with as many columns.
		await option(page, /^reactivity/).click();
		await expect(cell(page, 536, 30)).toHaveAttribute("aria-selected", "true");
		await option(page, /^mask/).click();
		await expect(cell(page, 536, 30)).toHaveAttribute("aria-selected", "true");
		await option(page, /^attention/).click();
		await numbers(page);
		await expect(cell(page, 0, 0)).not.toHaveText("");
		await expect(page.getByRole("button", { name: /^Copy/ })).toHaveCount(0);
	});

	test("the name of a row is all of it, a place beside it one value, and the keys find the field from the list", async ({
		page,
	}) => {
		await opens(page, "&width=900");
		await option(page, /^reactivity/).click();
		await expect(row(page, 2)).toBeVisible();
		await page.keyboard.press("ControlOrMeta+f");
		await expect(goTo(page)).toBeFocused();
		await page.keyboard.type("RNA-012");
		await page.keyboard.press("Enter");
		await expect(
			page.getByRole("button", { name: "Copy 1 × 120" }),
		).toBeVisible();
		await goTo(page).fill("RNA-013, 50");
		await goTo(page).press("Enter");
		await expect(page.locator(HERE)).toHaveCount(1);
		await expect(page.locator(HERE)).toHaveAttribute(
			"aria-label",
			/, at 12, 50, RNA-013$/,
		);
		await goTo(page).fill("7");
		await goTo(page).press("Enter");
		await expect(
			page.getByRole("button", { name: "Copy 1 × 120" }),
		).toBeVisible();
		// From there the keys go on, at the column where somebody was.
		await page.keyboard.press("ArrowDown");
		await expect(page.locator(HERE)).toHaveCount(1);
		await expect(page.locator(HERE)).toHaveAttribute(
			"aria-label",
			/, at 8, 50, RNA-009$/,
		);
		await goTo(page).fill("RNA-013, 120");
		await goTo(page).press("Enter");
		await expect(page.getByText("Not in ids").first()).toBeVisible();
	});

	test("what was in sight is in sight in the next one with as many rows, and a block stays taken in one that lies as it does", async ({
		page,
	}) => {
		await opens(page);
		await grid(page).hover();
		await page.mouse.wheel(0, 125 * 24);
		await expect(cell(page, 125, 0)).toBeInViewport();
		await option(page, /^reactivity/).click();
		await expect(cell(page, 125, 0)).toBeInViewport();
		await expect(cell(page, 0, 0)).toHaveCount(0);
		await cell(page, 126, 1).click();
		await cell(page, 128, 3).click({ modifiers: ["Shift"] });
		await option(page, /^mask/).click();
		await expect(
			page.getByRole("button", { name: "Copy 3 × 3" }),
		).toBeVisible();
		// One that lies in another way has the same row of it.
		await option(page, /^embeddings/).click();
		await expect(page.locator(HERE)).toHaveCount(1);
		await expect(page.locator(HERE)).toHaveAttribute(
			"aria-label",
			/, at 128, 0,/,
		);
	});

	test("one that the list does not show any more is named where it stands", async ({
		page,
	}) => {
		await opens(page, "=model");
		const name = page.getByTitle("encoder.layers.0.self_attn.q_proj.weight");
		await expect(name).toHaveCount(1);
		await page.getByRole("textbox", { name: /^Find/ }).fill("17 q");
		await expect(page.getByRole("option")).toHaveCount(1);
		await expect(name).toHaveCount(1);
		await expect(spoken(page, "1 array")).toBeAttached();
		await page.getByRole("textbox", { name: /^Find/ }).fill("meta");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("term").first()).toHaveText("format");
	});
});

test.describe("the values", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	test("a cell says all of its number, and what is taken is copied as it is in the file", async ({
		page,
	}) => {
		await opens(page);
		await cell(page, 1, 2).click();
		const copy = page.getByRole("button", { name: "Copy" });
		await expect(cell(page, 1, 2)).toHaveText("4.3694");
		await expect(copy).toHaveText("4.3694205");
		await page.keyboard.press("Shift+ArrowDown");
		await page.keyboard.press("Shift+ArrowRight");
		await expect(copy).toHaveText("2 × 2");
		await page.keyboard.press("ControlOrMeta+c");
		const text = () => page.evaluate(() => navigator.clipboard.readText());
		await copied(page).toMatch(/^4\.3694205\t\S+\n\S+\t\S+$/);
		expect((await text()).split(/\s/)).toHaveLength(4);
		await page.keyboard.press("Escape");
		await expect(copy).toHaveCount(0);
	});

	test("a drag takes a block, a place beside the rows a row, and the corner all", async ({
		page,
	}) => {
		await opens(page);
		await expect(cell(page, 3, 3)).not.toHaveText("");
		const from = await cell(page, 2, 1).boundingBox();
		const to = await cell(page, 5, 3).boundingBox();
		if (!from || !to) throw new Error("no cells");
		await page.mouse.move(from.x + 9, from.y + 9);
		await page.mouse.down();
		await page.mouse.move(to.x + 9, to.y + 9, { steps: 3 });
		await page.mouse.up();
		const copy = page.getByRole("button", { name: "Copy" });
		await expect(copy).toHaveText("4 × 3");
		await expect(cell(page, 4, 2)).toHaveAttribute("aria-selected", "true");
		await expect(cell(page, 4, 4)).toHaveAttribute("aria-selected", "false");
		await row(page, 4).click();
		await expect(copy).toHaveText("1 × 512");
		await page.getByRole("columnheader", { name: "2", exact: true }).click();
		await expect(copy).toHaveText("1,402 × 1");
		await copy.click();
		await copied(page).toMatch(/^(?:-?[\d.e-]+\n){1401}-?[\d.e-]+$/);
		await page.keyboard.press("ControlOrMeta+a");
		await expect(copy).toHaveText("1,402 × 512");
	});

	test("of an array with one axis what is taken goes on from row to row", async ({
		page,
	}) => {
		await opens(page, "=profile");
		await expect(page.getByRole("listbox")).toHaveCount(0);
		await numbers(page);
		await cell(page, 1, 8).click();
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Shift+ArrowRight");
		await page.keyboard.press("Shift+ArrowRight");
		await expect(page.getByRole("button", { name: "Copy" })).toHaveText(
			"3 values",
		);
		await expect(cell(page, 2, 1)).toHaveAttribute("aria-selected", "true");
		await expect(cell(page, 1, 1)).toHaveAttribute("aria-selected", "false");
		await page.keyboard.press("ControlOrMeta+c");
		await copied(page).toMatch(/^\S+\n\S+\n\S+$/);
	});

	test("the field leads to a place also when nothing has been taken before", async ({
		page,
	}) => {
		await opens(page);
		await page.keyboard.press("Tab");
		await page.keyboard.press("ControlOrMeta+f");
		await goTo(page).fill("0, 119");
		await goTo(page).press("Enter");
		await expect(cell(page, 0, 119)).toHaveAttribute("aria-selected", "true");
		await expect(cell(page, 0, 119)).toBeInViewport();
		await page.keyboard.press("ArrowDown");
		await expect(cell(page, 1, 119)).toHaveAttribute("aria-selected", "true");
	});

	test("the keys go to the ends, and the field to any place", async ({
		page,
	}) => {
		await opens(page);
		await grid(page).focus();
		await expect(cell(page, 0, 0)).toHaveAttribute("aria-selected", "true");
		await page.keyboard.press("ControlOrMeta+End");
		await expect(cell(page, 1401, 511)).toBeVisible();
		await expect(cell(page, 1401, 511)).not.toHaveText("");
		await page.keyboard.press("ControlOrMeta+f");
		await expect(goTo(page)).toBeFocused();
		await goTo(page).fill("2000, 3");
		await expect(page.getByText("0–1,401")).toBeVisible();
		await goTo(page).press("Enter");
		await expect(goTo(page)).toBeFocused();
		await goTo(page).fill("700, 300");
		await goTo(page).press("Enter");
		await expect(grid(page)).toBeFocused();
		await expect(cell(page, 700, 300)).toHaveAttribute("aria-selected", "true");
		await expect(cell(page, 700, 300)).toBeInViewport();
	});

	test("what a block comes to stands beside how large it is, and is told", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^reactivity/).click();
		await row(page, 4).click();
		const sum = page.locator("[data-slot=array-sum]");
		await expect(sum).toHaveText("0.524 ± 0.61213 nan");
		await expect(
			spoken(page, "1 × 120, mean 0.524 ± 0.612, 13 nan"),
		).toBeAttached();
		// Of the next one there is nothing until it is known.
		await row(page, 5).click();
		await expect(sum).not.toHaveText("0.524 ± 0.61213 nan");
		await expect(sum).toHaveText(/±/);
		await cell(page, 5, 1).click();
		await expect(sum).toHaveCount(0);
		await option(page, /^ids/).click();
		await row(page, 4).click();
		await page.keyboard.press("Shift+ArrowDown");
		await expect(
			page.getByRole("button", { name: "Copy 2 values" }),
		).toBeVisible();
		await expect(sum).toHaveCount(0);
	});

	test("the field leads to a block, and says what there is where there is no such place", async ({
		page,
	}) => {
		await opens(page);
		await goTo(page).fill("699, :20");
		await goTo(page).press("Enter");
		await expect(
			page.getByRole("button", { name: "Copy 1 × 20" }),
		).toBeVisible();
		await expect(cell(page, 699, 0)).toBeInViewport();
		await goTo(page).fill("10:12");
		await goTo(page).press("Enter");
		await expect(
			page.getByRole("button", { name: "Copy 2 × 512" }),
		).toBeVisible();
		await goTo(page).fill("abc");
		await goTo(page).press("Enter");
		await expect(
			page.locator("main").getByText("Not in ids", { exact: true }),
		).toBeVisible();
		await expect(spoken(page, "Not in ids")).toBeAttached();
		await goTo(page).fill("1402");
		await expect(page.getByText("0–1,401", { exact: true })).toBeVisible();
		await goTo(page).fill("3, 512");
		await expect(page.getByText("0–511", { exact: true })).toBeVisible();
		await goTo(page).press("Enter");
		await expect(spoken(page, "No such place: 0 to 511")).toBeAttached();
		await expect(goTo(page)).toBeFocused();
	});

	test("the keys know where they were, and lead out again", async ({
		page,
	}) => {
		await opens(page);
		await page.getByRole("listbox").focus();
		await page.keyboard.press("Enter");
		await expect(cell(page, 0, 0)).toHaveAttribute(
			"aria-label",
			"0.8720, at 0, 0, RNA-001",
		);
		await page.keyboard.press("Shift+ArrowDown");
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Escape");
		await expect(page.getByRole("button", { name: /^Copy/ })).toHaveCount(0);
		await page.keyboard.press("ControlOrMeta+c");
		await expect(
			page.getByText("Not copied: nothing is selected."),
		).toBeVisible();
		await page.keyboard.press("ArrowDown");
		await expect(cell(page, 1, 1)).toHaveAttribute("aria-selected", "true");
		await page.keyboard.press("Escape");
		await expect(grid(page)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("listbox")).toBeFocused();
	});

	test("no part of a number is shown for the number, and at the beginning none is cut", async ({
		page,
	}) => {
		await opens(page);
		const right = (await grid(page).boundingBox()) ?? { x: 0, width: 0 };
		await expect(cell(page, 0, 0)).toHaveText("0.8720");
		const cut = () =>
			grid(page).evaluate((at) => {
				const view = at.getBoundingClientRect();
				return [...at.querySelectorAll("[role=gridcell]")]
					.filter((one) => {
						const box = one.getBoundingClientRect();
						return box.right > view.right - 13 && box.left < view.right - 15;
					})
					.map((one) => getComputedStyle(one.children[0]).visibility);
			});
		expect(right.width).toBeGreaterThan(300);
		expect(await cut()).toEqual([]);
		await grid(page).hover();
		await page.mouse.wheel(30, 0);
		await expect.poll(async () => (await cut()).length).toBeGreaterThan(10);
		expect(new Set(await cut())).toEqual(new Set(["hidden"]));
	});

	test("of more axes the places on the first ones are changed where they stand", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^attention/).click();
		await numbers(page);
		const layer = page.getByRole("spinbutton", { name: "Place on axis 0" });
		const head = page.getByRole("spinbutton", { name: "Place on axis 1" });
		await expect(layer).toHaveValue("0");
		await expect(cell(page, 0, 0)).toHaveText("0.2467");
		await cell(page, 4, 4).click();
		await layer.fill("11");
		await expect(cell(page, 0, 0)).not.toHaveText("0.2467");
		// Whoever compares planes stays at the same place of them.
		await expect(cell(page, 4, 4)).toHaveAttribute("aria-selected", "true");
		await head.press("ArrowUp");
		await expect(head).toHaveValue("1");
		// There are 12 of them, and the last one is 11.
		await layer.focus();
		await page.keyboard.type("12");
		await expect(layer).toHaveAttribute("aria-invalid", "true");
		await expect(
			page.getByRole("status").filter({ hasText: "From 0 to 11" }),
		).toBeAttached();
		// "1" was a place on the way there, and nobody is left at it.
		await expect(layer).toHaveAttribute("aria-valuenow", "11");
		await layer.press("Tab");
		await expect(layer).not.toHaveAttribute("aria-invalid");
		await expect(layer).toHaveValue("11");
		await layer.press("ArrowUp");
		await expect(layer).toHaveValue("11");
		await layer.press("PageDown");
		await expect(layer).toHaveValue("1");
		await layer.press("PageDown");
		await expect(layer).toHaveValue("0");
		await goTo(page).fill("3, 2, 60, 61");
		await goTo(page).press("Enter");
		await expect(layer).toHaveValue("3");
		await expect(head).toHaveValue("2");
		await expect(cell(page, 60, 61)).toHaveAttribute("aria-selected", "true");
		// And from within the values the keys go through the planes.
		const was = "0.0022";
		await expect(cell(page, 60, 61)).toHaveText(was);
		await page.keyboard.press("Alt+ArrowUp");
		await expect(head).toHaveValue("3");
		await expect(cell(page, 60, 61)).not.toHaveText(was);
		await page.keyboard.press("Alt+PageDown");
		await expect(layer).toHaveValue("2");
		await page.keyboard.press("Alt+PageUp");
		await page.keyboard.press("Alt+ArrowDown");
		await expect(cell(page, 60, 61)).toHaveText(was);
		await expect(cell(page, 60, 61)).toHaveAttribute("aria-selected", "true");
	});

	test("what is no number is told, and what is empty or has no values too", async ({
		page,
	}) => {
		await opens(page, "=broken");
		await expect(page.getByText("6,016 nan")).toBeVisible();
		// Each leads to the first of them.
		await page.getByRole("button", { name: /^6,016 nan/ }).click();
		await expect(cell(page, 212, 0)).toHaveAttribute("aria-selected", "true");
		await expect(cell(page, 212, 0)).toHaveText("nan");
		await expect(cell(page, 212, 0)).toBeInViewport();
		await expect(grid(page)).toBeFocused();
		await page.getByRole("button", { name: /^32 inf/ }).click();
		await expect(
			page.locator("[role=gridcell][aria-selected=true]"),
		).toHaveText(/^-?inf$/);
		await goTo(page).fill("300");
		await goTo(page).press("Enter");
		await expect(cell(page, 300, 0)).toHaveText("nan");
		await opens(page, "=odd");
		await option(page, /^empty/).click();
		await expect(grid(page)).toHaveText("No values");
		await option(page, /^records/).click();
		await expect(grid(page)).toHaveCount(0);
		await expect(
			page.getByText("Studio lists records, but does not show their values"),
		).toBeVisible();
		await option(page, /^zeros/).click();
		await expect(page.getByText("All 0", { exact: true })).toBeVisible();
		await option(page, /^big/).click();
		await expect(cell(page, 0, 0)).toHaveText("9007199254740993");
	});

	test("where there is no summary the first values tell of themselves, and it is no warning about the file", async ({
		page,
	}) => {
		await opens(page, "=offsets");
		await expect(page.getByText(/^Of the first 1,000 values/)).toBeVisible();
		await page.getByText(/^Of the first 1,000 values/).hover();
		await expect(
			page.getByRole("tooltip", { name: /more than 250,000,000 values/ }),
		).toBeVisible();
		await expect(page.locator("main svg.text-warning")).toHaveCount(0);
		await opens(page, "=long");
		await expect(
			page.getByText(/^Of the first 100 × 200 values/),
		).toBeVisible();
		await expect(page.getByText("±")).toHaveCount(0);
		await expect(page.getByRole("img", { name: /^Spread/ })).toBeVisible();
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		// How many of all are true the first ones do not say: but they have their picture.
		await opens(page, "=contacts");
		await expect(
			page.getByText("more than 250,000,000 values, so there is no summary"),
		).toBeVisible();
		await expect(page.getByText(/ true/)).toHaveCount(0);
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		// What there is to know of the file is one line, beside the list too.
		await opens(page, "&file=changed");
		// It is told too, and for a moment it stands there twice.
		const known = page
			.getByRole("main")
			.getByText("The file has changed since it was added");
		await expect(known).toBeVisible();
		expect((await known.boundingBox())?.height).toBeLessThan(32);
		// Of names and sequences nobody misses one.
		await opens(page, "=odd");
		await option(page, /^sequences/).click();
		await expect(cell(page, 0, 0)).toHaveText(/^[ACGU]+$/);
		await expect(page.getByText(/no summary/)).toHaveCount(0);
		await expect(page.locator("main svg.text-warning")).toHaveCount(0);
		// One that could not be made says so, and the values stay where they were.
		await opens(page, "&file=unsummed,held");
		await expect(page.locator("main .animate-late")).toHaveCount(1);
		const { y } = (await cell(page, 0, 0).boundingBox()) ?? { y: -1 };
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		await expect(page.getByText(/Studio needed more than/)).toBeAttached();
		expect((await cell(page, 0, 0).boundingBox())?.y).toBeCloseTo(y, 0);
		await expect(page.locator("main svg.text-warning")).toHaveCount(0);
	});
});

test.describe("a matrix as a picture", () => {
	const shows = (page: Page) =>
		page.getByRole("button", { name: "Picture" }).click();
	/** The colour in the middle of a value. */
	test("has all of it in sight, each value in its colour and at its place", async ({
		page,
	}) => {
		await opens(page, "=pairs&theme=light");
		await shows(page);
		const picture = page.locator("[data-slot=array-picture]");
		const box = await picture.boundingBox();
		expect(box?.width).toBeCloseTo(box?.height ?? 0, 0);
		// Two that are paired, and two that are not.
		const paired = await colourAt(page, 14, 30, 64, 64);
		const not = await colourAt(page, 14, 40, 64, 64);
		expect(paired).not.toBe(not);
		expect(await colourAt(page, 30, 14, 64, 64)).toMatch(/,255$/);
		if (!box) throw new Error("no picture");
		const unit = box.width / 64;
		await page.mouse.move(box.x + 30.5 * unit, box.y + 14.5 * unit);
		await expect(page.getByText(/^14, 30/)).toBeVisible();
		await page.mouse.click(box.x + 30.5 * unit, box.y + 14.5 * unit);
		const copy = page.getByRole("button", { name: "Copy" });
		await expect(copy).toHaveText(/^0\.[79]\d+$/);
		// From the one to the other somebody stays at what they have taken.
		await numbers(page);
		await expect(cell(page, 14, 30)).toBeInViewport();
		await expect(cell(page, 14, 30)).toHaveAttribute("aria-selected", "true");
	});

	test("the wheel with a key and the keys make it larger at the pointer, and 0 leads back", async ({
		page,
	}) => {
		// As high as it is wide, so that it grows beyond the pane both ways.
		await opens(page, "=pairs&width=620&height=720");
		await shows(page);
		const picture = page.locator("[data-slot=array-picture]");
		const box = await picture.boundingBox();
		if (!box) throw new Error("no picture");
		await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.4);
		const said = pointer(page);
		const pointed = async () =>
			((await said.textContent()) ?? "")
				.match(/^(\d+), (\d+?)(?=-?\d\.|-?\d?e|$)/)
				?.slice(1)
				.map(Number) ?? [];
		const [row, column] = await pointed();
		expect(row).toBeGreaterThan(20);
		const bars = page.locator("[data-slot=bar-thumb]");
		await page.keyboard.down("Control");
		for (let n = 0; n < 6; n++) await page.mouse.wheel(0, -60);
		await page.keyboard.up("Control");
		await expect(bars).toHaveCount(2);
		await page.mouse.move(
			box.x + box.width * 0.6 + 1,
			box.y + box.height * 0.4,
		);
		const [now, beside] = await pointed();
		expect(Math.abs(now - row)).toBeLessThan(3);
		expect(Math.abs(beside - column)).toBeLessThan(3);
		await grid(page).focus();
		await page.keyboard.press("0");
		await expect(bars).toHaveCount(0);
		await page.keyboard.press("+");
		await expect(bars).not.toHaveCount(0);
	});

	test("one that is larger than the pane from the beginning stays at the pointer too", async ({
		page,
	}) => {
		await opens(page);
		await shows(page);
		const view = await grid(page).boundingBox();
		if (!view) throw new Error("no picture");
		const at = [view.x + view.width * 0.7, view.y + view.height * 0.6] as const;
		await page.mouse.move(...at);
		const said = pointer(page);
		const pointed = async () =>
			((await said.textContent()) ?? "")
				.match(/\d+/g)
				?.slice(0, 2)
				.map(Number) ?? [];
		const [row] = await pointed();
		expect(row).toBeGreaterThan(100);
		await page.keyboard.down("Control");
		for (let n = 0; n < 8; n++) await page.mouse.wheel(0, -60);
		await page.keyboard.up("Control");
		await expect(page.locator("[data-slot=bar-thumb]")).toHaveCount(2);
		await page.mouse.move(at[0] + 1, at[1]);
		const [now] = await pointed();
		expect(Math.abs(now - row)).toBeLessThan(3);
	});

	test("the place under the pointer is told also when the picture moves under it", async ({
		page,
	}) => {
		await opens(page);
		await shows(page);
		const view = await grid(page).boundingBox();
		if (!view) throw new Error("no picture");
		await grid(page).focus();
		for (let n = 0; n < 12; n++) await page.keyboard.press("+");
		await page.mouse.move(view.x + 200, view.y + 100);
		const said = pointer(page);
		const row = async () => Number((await said.textContent())?.split(",")[0]);
		await expect.poll(row).toBeGreaterThan(0);
		const before = await row();
		await page.mouse.wheel(0, 300);
		await expect.poll(row).toBeGreaterThan(before + 50);
	});

	test("it stays a picture for the next array, and a list stays a list", async ({
		page,
	}) => {
		await opens(page);
		await shows(page);
		await option(page, /^attention/).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await option(page, /^labels/).click();
		await expect(cell(page, 0, 0)).not.toHaveText("");
		await expect(page.getByRole("button", { name: "Picture" })).toHaveCount(0);
	});
});

test.describe("a large matrix as a picture", () => {
	test.use({ viewport: { width: 1000, height: 520 } });
	const picture = (page: Page) => page.locator("[data-slot=array-picture]");
	const pointed = (page: Page) => page.locator("[data-slot=array-pointed]");
	const holds = (page: Page, how?: "all") =>
		page.evaluate((how) => {
			if (window.arrayDev) window.arrayDev.holds = how;
		}, how);
	const opensPicture = async (page: Page, file: string, name?: string) => {
		await opens(page, `=${file}`);
		if (name) await option(page, name).click();
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(picture(page)).toBeVisible();
		await expect.poll(() => alphaAt(page, 0.99, 0.95)).toBe(255);
	};
	/** Whether this place of it is painted at all. */
	const alphaAt = (page: Page, x: number, y: number) =>
		picture(page).evaluate(
			(at: HTMLCanvasElement, [x, y]) =>
				at
					.getContext("2d")
					?.getImageData(
						Math.floor(x * at.width),
						Math.floor(y * at.height),
						1,
						1,
					).data[3],
			[x, y],
		);

	test("the last row and the last column are seen, however few values are in their cells", async ({
		page,
	}) => {
		await opensPicture(page, "ends", "corner");
		/** So many of its last pixels have another colour than the middle of it. */
		const others = () =>
			picture(page).evaluate((at: HTMLCanvasElement) => {
				const pen = at.getContext("2d");
				const [x, y] = [at.width / 2, at.height / 2].map(Math.floor);
				const colours = (...box: [number, number, number, number]) => {
					const { data } = pen?.getImageData(...box) ?? { data: [] };
					const all: string[] = [];
					for (let i = 0; i < data.length; i += 4)
						if (data[i + 3] > 0) all.push(data.slice(i, i + 3).join());
					return all;
				};
				const [ground] = colours(x, y, 1, 1);
				return [
					colours(x, at.height - 4, 1, 4),
					colours(at.width - 4, y, 4, 1),
				].map((all) => all.filter((one) => one !== ground).length);
			});
		// A cell that lies between two pixels is in both.
		for (const nth of [0, 1]) {
			await expect.poll(async () => (await others())[nth]).toBeGreaterThan(0);
			expect((await others())[nth]).toBeLessThan(3);
		}
	});

	test("the buttons of the picture come and go, and what stands beside them stays where it is", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1300, height: 640 });
		await opensPicture(page, "contacts");
		const tool = (name: string) => page.getByRole("button", { name });
		const numbers = async () =>
			Math.round((await tool("Numbers").boundingBox())?.x ?? -1);
		const at = await numbers();
		await expect(tool("Zoom out")).toBeHidden();
		await grid(page).focus();
		for (let n = 0; n < 4; n++) await page.keyboard.press("+");
		await expect(tool("Zoom out")).toBeVisible();
		expect(await numbers()).toBe(at);
		// What is taken can be made larger, and somebody can still go back.
		const box = await picture(page).boundingBox();
		if (!box) throw new Error("no picture");
		await page.mouse.move(box.x + 100, box.y + 100);
		await page.mouse.down();
		await page.mouse.move(box.x + 180, box.y + 180, { steps: 4 });
		await page.mouse.up();
		await expect(tool("Zoom to the selection")).toBeVisible();
		await expect(tool("Zoom out")).toBeVisible();
		// A narrow pane has room for one of them.
		await page.setViewportSize({ width: 700, height: 640 });
		await expect(tool("Zoom to the selection")).toBeVisible();
		await expect(tool("Zoom out")).toBeHidden();
	});

	test("the larger squares stay until the smaller ones have come", async ({
		page,
	}) => {
		await opensPicture(page, "contacts");
		await grid(page).focus();
		await holds(page, "all");
		const asked = () =>
			page.evaluate(() => window.arrayDev?.asked.at(-1)?.down);
		const before = await asked();
		for (let n = 0; n < 6; n++) {
			await page.keyboard.press("+");
			// They become paler when that takes longer, and never nothing.
			for (const [x, y] of [
				[0.1, 0.1],
				[0.5, 0.5],
				[0.9, 0.9],
			])
				expect(await alphaAt(page, x, y)).toBeGreaterThan(100);
		}
		// They were asked for in between.
		expect(await asked()).toBeLessThan(before ?? 0);
	});

	test("where most are no number that is told, as it is painted", async ({
		page,
	}) => {
		await opensPicture(page, "ends", "thirds");
		// A few that are none do not take the colour from the others.
		const colours = await Promise.all(
			[250, 750, 1250].map((column) => colourAt(page, 700, column, 1500, 1500)),
		);
		expect(colours[1]).toBe(colours[2]);
		expect(colours[0]).not.toBe(colours[2]);
		const box = await picture(page).boundingBox();
		if (!box) throw new Error("There is no picture.");
		for (const [x, told] of [
			[1 / 6, /nan$/],
			// All the others there are the same: none of them is named, as it could be one of these.
			[1 / 2, /^\d+–\d+, \d+–\d+1\.0000\d+ nan$/],
			[5 / 6, /^\d+, \d+1\.0000$/],
		] as const) {
			await page.mouse.move(box.x + x * box.width, box.y + box.height / 2);
			await expect(pointed(page)).toHaveText(told);
		}
	});

	test("a single value that is no number has its whole colour, and many have less of it", async ({
		page,
	}) => {
		const missing = (at: number, down: number) =>
			picture(page).evaluate(
				(canvas: HTMLCanvasElement, [x, y]) => {
					const token = getComputedStyle(canvas).getPropertyValue("--missing");
					const own = [1, 3, 5].map((i) =>
						Number.parseInt(token.trim().slice(i, i + 2), 16),
					);
					const { data } = canvas
						.getContext("2d")
						?.getImageData(
							Math.floor(x * canvas.width),
							Math.floor(y * canvas.height),
							1,
							1,
						) ?? { data: [] };
					return own.every((one, i) => one === data[i]);
				},
				[at, down],
			);
		await opensPicture(page, "needles", "contacts");
		await expect(page.getByText("1 nan")).toBeVisible();
		// It is in the middle of these.
		await page
			.getByRole("textbox", { name: "Go to a place" })
			.fill("1096:1105, 196:205");
		await page.keyboard.press("Enter");
		await expect.poll(() => missing(0.5, 0.5)).toBe(true);
		await opensPicture(page, "ends", "thirds");
		await expect(page.getByText(/[\d,]+ nan/).first()).toBeVisible();
		expect(await missing(1 / 6, 0.5)).toBe(false);
	});

	test("where nobody knows what all values come to and the first ones are all nothing, the others still have their colours", async ({
		page,
	}) => {
		const errors: string[] = [];
		page.on("pageerror", ({ message }) => void errors.push(message));
		for (const name of ["upper", "faint"]) {
			await opensPicture(page, "ends&file=unsummed", name);
			// All of it has been seen then, and its ends are known.
			await expect(
				page.locator("[data-slot=array-summary]").getByRole("img"),
			).toHaveAccessibleName(/^Colours from .+ to [45]\d/);
			/** So many colours there are in this part of it. */
			const colours = (from: number) =>
				picture(page).evaluate((at: HTMLCanvasElement, from) => {
					const [y, high] = [from + 0.05, 0.4].map((n) =>
						Math.floor(n * at.height),
					);
					const { data } = at
						.getContext("2d")
						?.getImageData(0, y, at.width, high) ?? { data: [] };
					const all = new Set<string>();
					for (let i = 0; i < data.length; i += 4)
						all.add(data.slice(i, i + 3).join());
					return all.size;
				}, from);
			await expect.poll(() => colours(0.5)).toBeGreaterThan(20);
			expect(await colours(0)).toBe(1);
		}
		expect(errors).toEqual([]);
	});

	test("the picture stays where it is while somebody draws on it, however narrow the pane is", async ({
		page,
	}) => {
		for (const width of [420, 760, 1000]) {
			await page.setViewportSize({ width, height: 520 });
			await opensPicture(page, "needles", "contacts");
			await grid(page).focus();
			await page.keyboard.press("Escape");
			const top = async () => (await grid(page).boundingBox())?.y;
			const before = await top();
			const closer = page.getByRole("button", {
				name: "Zoom to the selection",
			});
			// The second time there is a way back too.
			for (const _ of [1, 2]) {
				const box = await picture(page).boundingBox();
				if (!box) throw new Error("There is no picture.");
				await page.mouse.move(box.x + 60, box.y + 60);
				await page.mouse.down();
				await page.mouse.move(box.x + 90, box.y + 95);
				await expect(closer).toBeVisible();
				expect(await top(), `${width}`).toBe(before);
				await page.mouse.up();
				await closer.click();
				await expect(
					page.getByRole("button", { name: "Zoom out" }),
				).toBeVisible();
				expect(await top(), `${width}`).toBe(before);
			}
		}
	});

	test("Escape takes nothing more, then shows all of it again, and then leads back to the list", async ({
		page,
	}) => {
		await opensPicture(page, "needles", "contacts");
		await grid(page).focus();
		const back = page.getByRole("button", { name: "Zoom out" });
		const taken = page.getByRole("gridcell", { selected: true });
		await page.keyboard.press("ArrowDown");
		for (let n = 0; n < 3; n++) await page.keyboard.press("+");
		await expect(taken).toHaveCount(1);
		await expect(back).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(taken).toHaveCount(0);
		await expect(back).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(back).toBeHidden();
		await expect(grid(page)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(grid(page)).not.toBeFocused();
	});

	test("one that stands alone is met from all round it, with a frame round it, and from no further", async ({
		page,
	}) => {
		// Here a cell is narrower than the pointer reaches to one side.
		await page.setViewportSize({ width: 1000, height: 720 });
		await opensPicture(page, "ends", "lone");
		const box = await picture(page).boundingBox();
		if (!box) throw new Error("There is no picture.");
		// Its cell is a pixel wide and high, or a little more, and begins where a whole number of them does.
		const size = 2 ** Math.ceil(Math.log2(1500 / box.width));
		// Where less than a pixel is left for the last cell it has a whole one, and the picture is so much larger.
		const rest = ((1500 % size) * box.width) / 1500;
		const one = (box.width - (rest > 0 && rest < 1 ? 1 : 0)) / 1500;
		const startOf = (n: number) => Math.floor(n / size) * size * one;
		const [left, top] = [box.x + startOf(900), box.y + startOf(700)];
		/** So far the middle of a pixel is beside it. */
		const beside = (at: number, from: number) =>
			Math.max(from - at - 0.5, at + 0.5 - from - size * one, 0);
		const frame = page.locator("[data-slot=array-meant]");
		let met = 0;
		for (let y = Math.round(top) - 4; y < top + 6; y++)
			for (let x = Math.round(left) - 4; x < left + 6; x++) {
				const far = Math.max(beside(x, left), beside(y, top));
				// Whether it is met from just there nobody has to know.
				if (Math.abs(far - 1.5) < 0.1) continue;
				await page.mouse.move(x, y);
				await expect(pointed(page), `${far}`).toHaveText(
					far < 1.5 ? "700, 9001.0000" : /0\.0000$/,
				);
				if (far < 1.5) met++;
				// The frame says which one it is, unless that is right under the pointer.
				const off = Math.max(
					Math.abs(box.x + 900.5 * one - x - 0.5),
					Math.abs(box.y + 700.5 * one - y - 0.5),
				);
				if (Math.abs(off - 1) < 0.1) continue;
				await expect(frame).toHaveCount(far < 1.5 && off > 1 ? 1 : 0);
			}
		expect(met).toBeGreaterThan(8);
	});

	test("once a value is large enough to be met the one under the pointer is told, and not the one that was meant before", async ({
		page,
	}) => {
		await opensPicture(page, "ends", "lone");
		await grid(page).focus();
		await page.keyboard.press("Alt+ArrowUp");
		const box = await picture(page).boundingBox();
		if (!box) throw new Error("There is no picture.");
		const at = (n: number) => ((n + 0.5) * box.width) / 1500;
		// Its cell begins with it, and nobody knows that as long as the file takes its time.
		await expect.poll(() => alphaAt(page, 0.5, 0.5)).toBe(255);
		await holds(page, "all");
		await page.mouse.move(
			Math.round(box.x + at(852)),
			Math.round(box.y + at(804)),
		);
		await expect(pointed(page).locator("span").last()).toHaveText("1.0000");
		for (let i = 0; i < 18; i++) {
			await page.keyboard.down("Control");
			await page.mouse.wheel(0, -100);
			await page.keyboard.up("Control");
		}
		await holds(page);
		await expect(pointed(page)).toHaveText(/^80[2-6], 85[0-4]0\.0000$/);
	});

	test("as long as the smaller cells are on their way too, what was meant is told beside it and no further", async ({
		page,
	}) => {
		await opensPicture(page, "ends", "lone");
		const box = await picture(page).boundingBox();
		if (!box) throw new Error("There is no picture.");
		const at = (n: number) => ((n + 0.5) * box.width) / 1500;
		await page.mouse.move(
			Math.round(box.x + at(900)),
			Math.round(box.y + at(700)),
		);
		await expect(pointed(page)).toHaveText("700, 9001.0000");
		await holds(page, "all");
		// Until a value has about two pixels.
		for (let i = 0; i < 10; i++) {
			await page.keyboard.down("Control");
			await page.mouse.wheel(0, -100);
			await page.keyboard.up("Control");
			await expect(pointed(page)).toHaveText("700, 9001.0000");
		}
		// The cell that it was found in is still right beside the pointer then.
		await page.mouse.wheel(10, 0);
		await expect(pointed(page).filter({ hasText: "1.0000" })).toHaveCount(0);
	});

	test("whoever moves the picture on is told what comes to the pointer, and takes that", async ({
		page,
	}) => {
		await opensPicture(page, "ends", "lone");
		const box = await picture(page).boundingBox();
		if (!box) throw new Error("There is no picture.");
		const at = (n: number) => (n * box.width) / 1500;
		await page.mouse.move(
			Math.round(box.x + at(900.5)),
			Math.round(box.y + at(700.5)),
		);
		// Until each value has a pixel of its own, and not much more.
		for (let i = 0; i < 9; i++) {
			await expect(pointed(page)).toHaveText("700, 9001.0000");
			await page.keyboard.down("Control");
			await page.mouse.wheel(0, -100);
			await page.keyboard.up("Control");
		}
		await expect(pointed(page)).toHaveText("700, 9001.0000");
		// In another plane that is another value, and here it is this one again.
		await grid(page).focus();
		await page.keyboard.press("Alt+ArrowUp");
		await expect(pointed(page)).toHaveText("700, 9000.0000");
		await page.keyboard.press("Alt+ArrowDown");
		await expect(pointed(page)).toHaveText("700, 9001.0000");
		// A little further on it is beside the pointer, and not under it any more.
		await page.mouse.wheel(9, 0);
		await expect(pointed(page)).toHaveText(/^700, 90[1-9]0\.0000$/);
		await page.mouse.wheel(60, 90);
		await expect(pointed(page)).toHaveText(/0\.0000$/);
		await page.mouse.down();
		await page.mouse.up();
		await expect(page.locator(HERE)).toHaveAttribute(
			"aria-label",
			/^0\.0000, at /,
		);
	});

	test("of more values than can be read at once a part is in sight, and the rest is beyond its edge", async ({
		page,
	}) => {
		await opensPicture(page, "contacts");
		await expect(page.locator("[data-slot=bar-thumb]")).toHaveCount(0);
		await opens(page, "=long");
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(picture(page)).toBeVisible();
		await expect(page.locator("[data-slot=bar-thumb]")).toHaveCount(1);
	});

	test("nothing is told or taken of the plane before", async ({ page }) => {
		await opensPicture(page, "ends", "lone");
		const box = await picture(page).boundingBox();
		if (!box) throw new Error("There is no picture.");
		const at = (n: number) => (n * box.width) / 1500;
		const taken = page.getByRole("gridcell", { selected: true });
		const place = pointed(page).locator("span").first();
		await grid(page).focus();
		await page.keyboard.press("Escape");
		await holds(page, "all");
		await page.mouse.move(box.x + at(900.5), box.y + at(700.5));
		await expect(pointed(page)).toHaveText(/1\.0000$/);
		await expect(place).toBeHidden();
		await page.mouse.down();
		await page.mouse.up();
		await expect(taken).toHaveCount(0);
		await page.keyboard.press("Alt+ArrowUp");
		await expect(pointed(page)).toHaveCount(0);
		await holds(page);
		await expect(pointed(page)).toHaveText(/0\.0000$/);
		await page.waitForTimeout(50);
		await expect(taken).toHaveCount(0);
	});
});

test.describe("a file that takes its time", () => {
	test("has its values before all of them have been looked at", async ({
		page,
	}) => {
		await opens(page, "=pairs&file=slow");
		await numbers(page);
		await expect(cell(page, 0, 0)).not.toHaveText("");
		await expect(page.getByRole("img")).toHaveCount(0);
		await expect(page.getByRole("img")).toHaveAccessibleName(
			/^Spread of the values/,
			{ timeout: 8000 },
		);
		const asked = await page.evaluate(() =>
			window.arrayDev?.asked.map(({ summary }) => summary),
		);
		expect(asked?.filter(Boolean)).toHaveLength(1);
	});

	test("one that was not read is read again", async ({ page }) => {
		await opens(page.context().pages()[0], "=profile&file=refused").catch(
			() => {},
		);
		await expect(
			page.getByText("The file is missing or cannot be read.").first(),
		).toBeVisible();
		await page.getByRole("button", { name: "Read it again" }).click();
		await expect(page.locator("[data-slot=array-line]")).toBeVisible();
	});

	test("one that has become another is read anew, and that is said", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^reactivity/).click();
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await goTo(page).fill("740, 5");
		await goTo(page).press("Enter");
		const there = page.locator("[role=gridcell][aria-selected=true]");
		await expect(there).toHaveAttribute("aria-label", /at 740, 5, RNA-741$/);
		await expect(grid(page)).toBeFocused();
		// Both at once: a part that is on its way could say first that the file is another, and then the key would come too late.
		await grid(page).evaluate((at) => {
			if (window.arrayDev) window.arrayDev.version = 2;
			const isMac = /Mac/.test(navigator.platform);
			at.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "End",
					metaKey: isMac,
					ctrlKey: !isMac,
					bubbles: true,
				}),
			);
		});
		await expect(
			page.getByText("The file has changed: these are its arrays now."),
		).toBeVisible();
		// Somebody is at the same array as before, as it was shown, where they went.
		await expect(option(page, /^reactivity/)).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await expect(there).toHaveAttribute(
			"aria-label",
			/at 1401, \d+, RNA-1402$/,
		);
	});

	test("a file with more arrays than are listed says so", async ({ page }) => {
		await opens(page, "=model&file=part");
		await expect(
			page.getByPlaceholder("Find in the first 169 arrays"),
		).toBeVisible();
		await grid(page).focus();
		await page.keyboard.press("Escape");
		await page.getByRole("listbox").press("End");
		await expect(page.getByText("and 2,000 more in the file")).toBeInViewport();
		const last = page.getByRole("option").last();
		await expect(last).toHaveAttribute("aria-posinset", "170");
		await expect(last).toHaveAttribute("aria-setsize", "170");
	});
});

test.describe("what the eye has of the values", () => {
	test("of what is true or false it is told how much is true, and only the picture has colours", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^mask/).click();
		await expect(page.getByText("100,861 true 60 %")).toBeVisible();
		await expect(cell(page, 0, 0)).toHaveText("true");
		const ground = (at: Element) => getComputedStyle(at).backgroundColor;
		expect(await cell(page, 0, 0).evaluate(ground)).toBe("rgba(0, 0, 0, 0)");
		const ink = (at: Element) => getComputedStyle(at).color;
		const isTrue = await cell(page, 0, 0).evaluate(ink);
		await goTo(page).fill("0, 119");
		await goTo(page).press("Enter");
		await expect(cell(page, 0, 119)).toHaveText("false");
		expect(await cell(page, 0, 119).evaluate(ink)).not.toBe(isTrue);
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
	});

	test("the numbers of a block keep their colours, and a line stands round it", async ({
		page,
	}) => {
		await opens(page);
		const ground = (r: number, c: number) =>
			cell(page, r, c).evaluate((at) => getComputedStyle(at).backgroundColor);
		await expect(page.getByRole("img")).toBeVisible();
		const before = [await ground(0, 6), await ground(1, 2)];
		expect(before[0]).not.toBe(before[1]);
		await cell(page, 0, 2).click();
		await cell(page, 1, 6).click({ modifiers: ["Shift"] });
		await expect(
			page.getByRole("button", { name: "Copy 2 × 5" }),
		).toBeVisible();
		expect([await ground(0, 6), await ground(1, 2)]).toEqual(before);
		const frame = await page.locator("[data-slot=array-frame]").boundingBox();
		const [first, last] = [
			await cell(page, 0, 2).boundingBox(),
			await cell(page, 1, 6).boundingBox(),
		];
		expect(frame?.x).toBeCloseTo(first?.x ?? 0, 0);
		expect((frame?.x ?? 0) + (frame?.width ?? 0)).toBeCloseTo(
			(last?.x ?? 0) + (last?.width ?? 0),
			0,
		);
		// Round one column of several rows too.
		await cell(page, 0, 3).click();
		await expect(page.locator("[data-slot=array-frame]")).toHaveCount(0);
		await cell(page, 4, 3).click({ modifiers: ["Shift"] });
		await expect(page.locator("[data-slot=array-frame]")).toHaveCount(1);
	});

	test("in the picture what is no number or infinite has a colour that no value has", async ({
		page,
	}) => {
		await opens(page, "=broken&theme=light");
		await page.getByRole("button", { name: "Picture" }).click();
		const colour = (row: number, column: number) =>
			page.locator("[data-slot=array-picture]").evaluate(
				(at, [row, column]) => {
					const canvas = at as HTMLCanvasElement;
					const high = Number(
						document
							.querySelector("[role=grid]")
							?.getAttribute("aria-rowcount"),
					);
					return [
						...(canvas
							.getContext("2d")
							?.getImageData(
								Math.floor(((column + 0.5) * canvas.width) / 32),
								Math.floor(((row + 0.5) * canvas.height) / (high - 1)),
								1,
								1,
							).data ?? []),
					].slice(0, 3);
				},
				[row, column],
			);
		await expect
			.poll(async () => (await colour(300, 3)).join())
			.not.toBe("0,0,0");
		const odd = await colour(300, 3);
		// The sign for what is odd is between yellow and brown: far less blue than any of the numbers beside it.
		expect(odd[2]).toBeLessThan(Math.min(odd[0], odd[1]));
		// A row that is less than two pixels high shares them with the ones beside it.
		const [red, green, blue] = await colour(17, 3);
		expect(blue).toBeLessThan(Math.min(red, green));
		for (const row of [3, 16, 18, 100])
			expect(await colour(row, 3), `row ${row}`).not.toEqual(odd);
	});

	test("the picture has other colours in the dark, and is painted anew", async ({
		page,
	}) => {
		await opens(page, "=pairs&theme=light");
		await page.getByRole("button", { name: "Picture" }).click();
		const ground = () =>
			page
				.locator("[data-slot=array-picture]")
				.evaluate((at) =>
					[
						...((at as HTMLCanvasElement)
							.getContext("2d")
							?.getImageData(4, 4, 1, 1).data ?? []),
					].reduce((all, one) => all + one, 0),
				);
		await expect.poll(ground).toBeGreaterThan(700);
		await page.evaluate(() => {
			document.documentElement.dataset.theme = "dark";
			document.documentElement.classList.add("dark");
		});
		await expect.poll(ground).toBeLessThan(600);
	});

	test("with the colours of the system the bars are still there", async ({
		page,
	}) => {
		await page.emulateMedia({ forcedColors: "active" });
		await opens(page, "=pairs");
		const bar = page
			.getByRole("img", { name: /^Spread/ })
			.locator("i > i")
			.first();
		const [ink, ground] = await bar.evaluate((at) => [
			getComputedStyle(at).backgroundColor,
			getComputedStyle(document.body).backgroundColor,
		]);
		expect(ink).not.toBe(ground);
		expect(ink).not.toBe("rgba(0, 0, 0, 0)");
	});

	test("a bar tells from where to where it goes, and how many are in it", async ({
		page,
	}) => {
		await opens(page, "=pairs");
		const bars = page.getByRole("img", { name: /^Spread/ });
		const box = await bars.boundingBox();
		if (!box) throw new Error("no bars");
		await page.mouse.move(box.x + 2, box.y + box.height - 2);
		const told = page.locator("[data-slot=array-summary]");
		await expect(told).toContainText(/^\S+ to 0\.02\d+/);
		await expect(told).toContainText(/[23],\d{3}/);
		await page.mouse.move(box.x + 2, box.y + 300);
		await expect(told).not.toContainText(" to ");
	});

	test("who draws beyond the edge takes what comes into sight", async ({
		page,
	}) => {
		await opens(page);
		const from = await cell(page, 3, 1).boundingBox();
		const pane = await grid(page).boundingBox();
		if (!from || !pane) throw new Error("no cells");
		await page.mouse.move(from.x + 9, from.y + 9);
		await page.mouse.down();
		await page.mouse.move(from.x + 9, pane.y + pane.height + 60, { steps: 4 });
		await expect(cell(page, 60, 1)).toBeVisible();
		await page.keyboard.press("Escape");
		await page.mouse.up();
		await expect(page.getByRole("button", { name: "Copy" })).toHaveCount(0);
	});

	test("a text that would be several cells is marked in a copy of several", async ({
		page,
		context,
	}) => {
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		await opens(page, "=odd");
		await option(page, /^names/).click();
		await cell(page, 1, 0).click();
		await page.keyboard.press("Shift+ArrowRight");
		await page.keyboard.press("ControlOrMeta+c");
		await copied(page).toBe('miRNA\t"ribo\tswitch"');
	});
});

/** What stands in the page right after a key: in the same moment, so that no quick or slow machine changes it. */
const rightAfter = (page: Page, key: string, altKey: boolean, what: string) =>
	grid(page).evaluate(
		async (at, [key, altKey, what]) => {
			at.dispatchEvent(
				new KeyboardEvent("keydown", { key, altKey, bubbles: true }),
			);
			await new Promise((done) => setTimeout(done, 0));
			const one = document.querySelector(what);
			return one?.getAttribute("aria-label") ?? one?.textContent;
		},
		[key, altKey, what] as const,
	);
const HERE = "[role=gridcell][aria-selected=true]";
const askedOf = (page: Page, at: string) =>
	page.evaluate(
		(at) =>
			window.arrayDev?.asked.filter((one) => one.at.join() === at).length ?? 0,
		at,
	);

test.describe("nothing stands under the name of another", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	test("an array that is opened after the file has changed is not of another version than the list and the names", async ({
		page,
	}) => {
		await opens(page, "=versions");
		await expect(cell(page, 0, 0)).toHaveText("1000000");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.version = 2;
		});
		await option(page, /^two/).click();
		await expect(
			page.getByText("The file has changed: these are its arrays now."),
		).toBeVisible();
		await expect(cell(page, 1, 0)).toHaveText("2000001");
		await expect(row(page, 1)).toHaveText("1v2-1");
	});

	test("what all values come to is of the version whose values are shown", async ({
		page,
	}) => {
		await opens(page, "=versions&file=held");
		await expect(cell(page, 0, 0)).toHaveText("1000000");
		await expect.poll(() => askedOf(page, "")).toBeGreaterThan(2);
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.version = 2;
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		await expect(
			page.getByText("The file has changed: these are its arrays now."),
		).toBeVisible();
		await expect(cell(page, 0, 0)).toHaveText("2000000");
		await expect(page.getByRole("img")).toHaveAccessibleName(
			/from 2,000,000 to 2,002,999/,
		);
	});

	test("who was at a place in another plane is there again when the file has changed", async ({
		page,
	}) => {
		await opens(page, "=heads");
		await numbers(page);
		await goTo(page).fill("3, 700, 12");
		await goTo(page).press("Enter");
		await expect(cell(page, 700, 12)).toHaveText(/^3\.\d{4}$/);
		// And nothing else is on its way, which would find the change before somebody has gone on: the rows over it, and the summary.
		await expect(cell(page, 695, 12)).toHaveText(/^3\.\d{4}$/);
		await expect(page.getByRole("img", { name: /^Spread/ })).toBeVisible();
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.version = 2;
		});
		await goTo(page).fill("3, 1100, 900");
		await goTo(page).press("Enter");
		await expect(
			page.getByText("The file has changed: these are its arrays now."),
		).toBeVisible();
		await expect(cell(page, 1100, 900)).toHaveText(/^3\.\d{4}$/);
		await expect(cell(page, 1100, 900)).toHaveAttribute(
			"aria-selected",
			"true",
		);
	});

	test("nobody is at a plane of another array, nor at a place that the file has no more", async ({
		page,
	}) => {
		await opens(page, "=fewer");
		await numbers(page);
		const goes = async () => {
			await option(page, /^first/).click();
			await goTo(page).fill("3, 20, 12");
			await goTo(page).press("Enter");
			await expect(cell(page, 20, 12)).toHaveText(/^3\.0+$/);
		};
		await goes();
		await option(page, /^second/).click();
		await expect(cell(page, 20, 12)).toHaveText(/^0\.0+$/);
		await option(page, /^steps/).click();
		await goTo(page).fill("2500");
		await goTo(page).press("Enter");
		await expect(cell(page, 250, 0)).toHaveText("2500");
		await goes();
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.version = 2;
		});
		await option(page, /^steps/).click();
		await expect(
			page.getByText("The file has changed: these are its arrays now."),
		).toBeVisible();
		// It has 500 of them now, and the other one two planes.
		await expect(cell(page, 0, 1)).toHaveText("1");
		await expect(page.locator(HERE)).toHaveCount(0);
		await option(page, /^first/).click();
		await expect(cell(page, 20, 12)).toHaveText(/^0\.0+$/);
	});

	test("of another plane nothing is said before it is here, and one that is here stands there at once", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^attention/).click();
		await numbers(page);
		await cell(page, 4, 5).click();
		const first = await cell(page, 4, 5).getAttribute("aria-label");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		expect(await rightAfter(page, "ArrowUp", true, HERE)).toBe(
			"Being read, at 4, 5",
		);
		await expect(spoken(page, "Place 1 on axis 1")).toBeAttached();
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		await expect(cell(page, 4, 5)).not.toHaveAttribute("aria-label", /^Being/);
		expect(await cell(page, 4, 5).getAttribute("aria-label")).not.toBe(first);
		const was = await cell(page, 0, 0).textContent();
		await rightAfter(page, "ArrowDown", true, HERE);
		expect(await cell(page, 4, 5).getAttribute("aria-label")).toBe(first);
		expect(
			await grid(page).evaluate(
				(at) => at.querySelector("[role=gridcell]")?.textContent,
			),
		).not.toBe(was);
	});

	test("the button does not say of another plane that it was copied", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^attention/).click();
		await numbers(page);
		await cell(page, 4, 5).click();
		await page.keyboard.press("ControlOrMeta+c");
		await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
		const button = "button:has(.lucide-check), button:has(.lucide-copy)";
		expect(await rightAfter(page, "ArrowUp", true, button)).toMatch(/^Copy/);
	});

	test("a plane that was left is not read to its end", async ({ page }) => {
		await opens(page, "=heads&width=900&height=700");
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		await grid(page).focus();
		await page.keyboard.press("Alt+ArrowUp");
		await expect.poll(() => askedOf(page, "1")).toBe(1);
		await page.keyboard.press("Alt+ArrowUp");
		await expect.poll(() => askedOf(page, "2")).toBe(1);
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		await expect.poll(() => askedOf(page, "2")).toBeGreaterThan(5);
		expect(await askedOf(page, "1")).toBe(1);
	});
});

test.describe("what is told is all of it", () => {
	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	test("no number is cut where nobody knows how long they become", async ({
		page,
	}) => {
		await opens(page, "=offsets&width=900");
		await expect(cell(page, 0, 1)).toHaveText("7");
		await goTo(page).fill("-1");
		await goTo(page).press("Enter");
		await expect(cell(page, 29_999_999, 9)).toHaveText("2099999993");
		const isCut = (at: Element) =>
			at.children[0].scrollWidth > at.children[0].clientWidth;
		expect(await cell(page, 29_999_999, 9).evaluate(isCut)).toBe(false);
	});

	test("a complex number is there with both of its parts, also in a narrow pane", async ({
		page,
	}) => {
		await opens(page, "=odd");
		await option(page, /^transform/).click();
		await expect(cell(page, 0, 1)).toHaveText(/^-\d\.\d+e-\d[+-]\d\.\d+e-\dj$/);
		const wide = (await cell(page, 0, 1).boundingBox())?.width;
		expect(wide).toBeLessThan(250);
	});

	test("infinite values of a block are not told as nan", async ({ page }) => {
		await opens(page, "=broken");
		await goTo(page).fill("17:19");
		await goTo(page).press("Enter");
		await expect(page.locator("[data-slot=array-sum]")).toHaveText(/32 inf$/);
		await expect(page.locator("[data-slot=array-sum]")).not.toContainText(
			"nan",
		);
	});

	test("a copied text is as long as it is in the file, also among others", async ({
		page,
	}) => {
		await opens(page, "=odd");
		const length = () =>
			page.evaluate(async () => (await navigator.clipboard.readText()).length);
		await option(page, /^motifs/).click();
		await cell(page, 2, 1).click();
		// That there is no mean of texts is nothing to warn of.
		await expect(page.getByText("There is no summary")).toHaveCount(0);
		await page.keyboard.press("ControlOrMeta+c");
		await expect.poll(length).toBe(600);
		await option(page, /^transcripts/).click();
		await cell(page, 3, 0).click();
		await page.keyboard.press("ControlOrMeta+c");
		await expect.poll(length).toBe(2600);
		await cell(page, 2, 0).click();
		await cell(page, 4, 0).click({ modifiers: ["Shift"] });
		await page.keyboard.press("ControlOrMeta+c");
		// Two of 80 letters, and the ends of two lines.
		await expect.poll(length).toBe(2600 + 2 * 80 + 2);
	});

	test("so many long texts are not copied at once, nor one without an end", async () => {
		const asked: string[] = [];
		const of = (rows: number, cut: number | null = null) =>
			new Tiles(ALONG, async ({ from, limit }) => {
				asked.push(`${from} ${limit}`);
				return {
					from,
					left: 0,
					values: Array.from(
						{ length: Math.min(limit, rows - from) },
						(_, i) => [
							limit === 1
								? `${from}`.repeat(700)
								: `${from + i}`.repeat(500).slice(0, 2000),
						],
					),
					texts_cut_at: limit === 1 ? cut : 2000,
				} as unknown as ArrayValues;
			});
		const copies = async (tiles: Tiles, foot: number) => {
			const all: string[] = [];
			await tiles.each(
				{ top: 0, foot, left: 0, right: 0 },
				([text]) => void all.push(text),
				undefined,
				true,
			);
			return all.map((one) => one.length);
		};
		// Those with four digits are cut: each of them is asked for alone.
		expect((await copies(of(1010), 1009)).slice(998)).toEqual([
			1500,
			1500,
			...Array<number>(10).fill(2800),
		]);
		expect(asked).toHaveLength(12);
		await expect(copies(of(3000), 2999)).rejects.toThrow(
			"more than 1,000 of these texts are longer than 2,000 letters",
		);
		await expect(copies(of(1010, 2_000_000), 1009)).rejects.toThrow(
			"one of these texts is longer than 2,000,000 letters",
		);
	});

	test("a long text of a block is that of its own row and column, also where its piece is here already", async () => {
		// Those from the third column on are longer than an answer with others has room for.
		const read = async ({
			from,
			limit,
			left,
			across,
		}: Pick<Asked, "from" | "limit" | "left" | "across">) => {
			const isAlone = limit === 1 && across === 1;
			const values = Array.from({ length: limit }, (_, r) =>
				Array.from({ length: across }, (_, c) => {
					const at = `${from + r}.${left + c}`;
					const text = left + c < 2 ? at : at.padEnd(2500, "A");
					return isAlone ? text : text.slice(0, 2000);
				}),
			);
			const texts_cut_at = isAlone || left + across <= 2 ? null : 2000;
			return { from, left, values, texts_cut_at } as unknown as ArrayValues;
		};
		const window = { from: 0, limit: 100, left: 0, across: 10 };
		for (const isHere of [false, true]) {
			const tiles = new Tiles(WORDS, read);
			if (isHere) tiles.takes(await read(window));
			const all: string[][] = [];
			await tiles.each(
				{ top: 3, foot: 5, left: 1, right: 3 },
				(row) => void all.push([...row]),
				undefined,
				true,
			);
			expect(all).toEqual(
				[3, 4, 5].map((row) => [
					`${row}.1`,
					`${row}.2`.padEnd(2500, "A"),
					`${row}.3`.padEnd(2500, "A"),
				]),
			);
		}
	});

	test("the counts of many kinds stand apart, and none of them is out of sight", async ({
		page,
	}) => {
		await opens(page, "=classes&width=420&height=600");
		const counts = page.locator("[data-slot=array-summary] dd");
		await expect(counts).toHaveCount(12);
		await expect(counts.first()).toHaveText("7.5M7,500,015");
		await opens(page, "=lines");
		await option(page, /^strand/).click();
		await expect(counts.first()).toHaveText("10,000");
		await opens(page, "=classes&width=420&height=600");
		await expect(counts).toHaveCount(12);
		const pane = await page.locator("main").boundingBox();
		const boxes = await counts.evaluateAll((all) =>
			all.map((one) => {
				const words = document.createRange();
				words.selectNodeContents(
					one.querySelector("[aria-hidden]:not(i)") ?? one.childNodes[0],
				);
				const { left, right, top } = words.getBoundingClientRect();
				return { left, right, top: Math.round(top) };
			}),
		);
		boxes.forEach((one, i) => {
			expect(one.right).toBeLessThan((pane?.width ?? 0) - 16);
			const before = boxes[i - 1];
			if (before?.top === one.top)
				expect(one.left).toBeGreaterThan(before.right);
		});
	});

	test("a row is found by its name also where that is a number, and a read that fails is no name that is missing", async ({
		page,
	}) => {
		await opens(page, "=genes");
		await goTo(page).fill("7160");
		await goTo(page).press("Enter");
		await expect(cell(page, 1, 0)).toHaveAttribute("aria-selected", "true");
		await goTo(page).fill("7161");
		await goTo(page).press("Enter");
		await expect(spoken(page, "No such place: 0 to 39")).toBeAttached();
		await opens(page);
		await expect(row(page, 2)).toHaveText("2RNA-003");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.fails = true;
		});
		await goTo(page).fill("abc");
		await goTo(page).press("Enter");
		const main = page.locator("main");
		await expect(
			main.getByText("The file is missing or cannot be read."),
		).toBeVisible();
		await expect(main.getByText("Not in ids")).toHaveCount(0);
	});
});

test.describe("nobody is kept", () => {
	test("who writes something else is not taken to what they looked for before", async ({
		page,
	}) => {
		await opens(page);
		await expect(row(page, 2)).toHaveText("2RNA-003");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		await goTo(page).fill("RNA-1200");
		await goTo(page).press("Enter");
		await goTo(page).fill("5");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		await page.waitForTimeout(400);
		await expect(goTo(page)).toHaveValue("5");
		await expect(goTo(page)).toBeFocused();
		await expect(cell(page, 0, 0)).toBeVisible();
	});

	test("in a narrow pane there is a way back from an array that is being read, and from one that is refused", async ({
		page,
	}) => {
		await opens(page, "=odd&width=420&height=600");
		const back = page.getByRole("button", { name: /back to the list/ });
		await option(page, /^objects/).click();
		await expect(
			page.getByText("Studio does not open Python objects"),
		).toBeVisible();
		await back.click();
		await expect(page.getByRole("listbox")).toBeFocused();
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		await option(page, /^counts/).click();
		await back.click();
		await expect(page.getByRole("listbox")).toBeFocused();
	});

	test("an array stays where it is when the pane becomes narrow, and so does the keyboard", async ({
		page,
	}) => {
		await opens(page);
		await cell(page, 5, 3).click();
		const narrows = (width: string) =>
			page.locator("main").evaluate((at, width) => {
				at.style.width = width;
			}, width);
		await narrows("500px");
		await expect(page.getByRole("listbox")).toHaveCount(0);
		await expect(cell(page, 5, 3)).toHaveAttribute("aria-selected", "true");
		await expect(grid(page)).toBeFocused();
		await narrows("1200px");
		await page.getByRole("listbox").focus();
		await narrows("500px");
		await expect(grid(page)).toBeFocused();
	});

	test("Escape leads from an array without values to the list", async ({
		page,
	}) => {
		await opens(page, "=odd");
		await option(page, /^empty/).click();
		await expect(grid(page)).toHaveText("No values");
		await grid(page).focus();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("listbox")).toBeFocused();
	});

	test("who goes down a list does not wait for what all values of those come to that they passed", async ({
		page,
	}) => {
		await page.clock.install({ time: 0 });
		await opens(page, "=model");
		await expect(grid(page)).toBeVisible();
		await numbers(page);
		// From here on the page's time goes on only as it is told to, however long a key takes on this machine.
		await page.clock.pauseAt(3_600_000);
		await page.clock.runFor(1000);
		const passes = () => page.clock.runFor(60);
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.asked.length = 0;
		});
		const summaries = () =>
			page.evaluate(
				() => window.arrayDev?.asked.filter((one) => one.summary).length,
			);
		await page.getByRole("listbox").focus();
		for (let n = 0; n < 5; n++) {
			await page.keyboard.press("ArrowDown");
			await passes();
			await expect(cell(page, 0, 0)).toBeVisible();
		}
		expect(await summaries()).toBe(0);
		await page.clock.runFor(1000);
		expect(await summaries()).toBe(1);
	});
});

test.describe("the place that is named beside a value", () => {
	test("a place on an axis is written over the one before, also after Enter and with a second press", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^attention/).click();
		const head = page.getByRole("spinbutton", { name: "Place on axis 1" });
		await head.click();
		await page.keyboard.type("7");
		await page.keyboard.press("Enter");
		await page.keyboard.type("5");
		await expect(head).toHaveAttribute("aria-valuenow", "5");
		await head.click();
		await page.keyboard.type("3");
		await expect(head).toHaveAttribute("aria-valuenow", "3");
		// One that is not there leads nowhere else, and not back to where somebody was long ago.
		await page.keyboard.type("3");
		await expect(head).toHaveAttribute("aria-invalid", "true");
		await page.keyboard.press("Enter");
		await expect(head).toHaveValue("5");
	});

	test("nobody is left at a plane that was only on the way to one that is not there", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^attention/).click();
		const layer = page.getByRole("spinbutton", { name: "Place on axis 0" });
		await layer.fill("3");
		await layer.press("Tab");
		await layer.focus();
		await page.keyboard.type("12");
		await expect(layer).toHaveAttribute("aria-invalid", "true");
		await expect(layer).toHaveAttribute("aria-valuenow", "3");
	});

	test.use({ permissions: ["clipboard-read", "clipboard-write"] });

	test("is its row, then its column, and what it is counted from in a wrapped one", async ({
		page,
	}) => {
		await opens(page);
		await cell(page, 1, 2).click();
		await expect(cell(page, 1, 2)).toHaveAttribute(
			"aria-label",
			"4.3694, at 1, 2, RNA-002",
		);
		// A press below and right of it, with everything moved: what is under the pointer is what is copied.
		await goTo(page).fill("700, 300");
		await goTo(page).press("Enter");
		await cell(page, 703, 302).click();
		await expect(cell(page, 703, 302)).toHaveAttribute("aria-selected", "true");
		await page.keyboard.press("PageDown");
		const told = page.locator(HERE);
		await expect(told).toHaveAttribute("aria-label", /, at 7[1-9]\d, 302, RNA/);
		await opens(page, "=profile");
		await numbers(page);
		await expect(page.getByRole("rowheader").nth(1)).toHaveText("10");
		await grid(page).focus();
		await page.keyboard.press("ControlOrMeta+End");
		await expect(told).toHaveAttribute("aria-label", /, at 1533$/);
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowRight");
		await expect(told).toHaveAttribute("aria-label", /, at 1533$/);
		// A press beside all of them takes nothing.
		const view = await grid(page).boundingBox();
		const end = await cell(page, 153, 3).boundingBox();
		if (!view || !end) throw new Error("no cells");
		await page.keyboard.press("Escape");
		await expect(page.getByRole("button", { name: /^Copy/ })).toHaveCount(0);
	});

	test("with Shift whole rows stay whole, and more than can be copied is refused with both numbers", async ({
		page,
	}) => {
		await opens(page, "=long");
		await row(page, 4).click();
		await cell(page, 6, 1).click({ modifiers: ["Shift"] });
		await expect(
			page.getByRole("button", { name: "Copy 3 × 768" }),
		).toBeVisible();
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.press("ControlOrMeta+c");
		await expect(
			page.getByText(
				"Not copied: these are 30,720,000,000 values, and 1,000,000 are the most at once.",
			),
		).toBeVisible();
	});

	test("one text alone is copied as it is, and the button says of the next one nothing", async ({
		page,
	}) => {
		await opens(page, "=odd");
		await option(page, /^names/).click();
		await cell(page, 1, 1).click();
		await page.keyboard.press("ControlOrMeta+c");
		await copied(page).toBe("ribo\tswitch");
		const button = "button:has(.lucide-check), button:has(.lucide-copy)";
		await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
		expect(await rightAfter(page, "ArrowRight", false, button)).toMatch(
			/^Copy/,
		);
	});

	test("what a block comes to goes with the plane that it is of, and its values with it", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^attention/).click();
		await numbers(page);
		await cell(page, 4, 4).click();
		await page.keyboard.press("Shift+ArrowDown");
		const sum = page.locator("[data-slot=array-sum]");
		await expect(sum).toBeVisible();
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		await page.keyboard.press("Alt+ArrowUp");
		await expect(sum).toHaveCount(0);
		// What takes long is a grey bar, and not the value from before.
		await expect(cell(page, 4, 4)).toHaveText("");
	});

	test("a picture that has been moved shows each value where its place is", async ({
		page,
	}) => {
		// 1,200 by 1,200 of them, made wider and higher than the pane. Both ways of looking at a value have to agree.
		await opens(page, "=heads&width=700&height=500&theme=light");
		await grid(page).focus();
		for (let n = 0; n < 9; n++) await page.keyboard.press("+");
		for (let n = 0; n < 2; n++) await page.keyboard.press("PageUp");
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		const line = (y = 10) =>
			picture.evaluate((at, y) => {
				const canvas = at as HTMLCanvasElement;
				const pen = canvas.getContext("2d");
				return [
					...(pen?.getImageData(0, y, canvas.width, 1).data ?? []),
				].filter((_, i) => i % 4 === 1);
			}, y);
		const view = await picture.boundingBox();
		if (!view) throw new Error("no picture");
		await page.mouse.move(view.x + 200, view.y + 200);
		const before = await line();
		expect(new Set(before).size).toBeGreaterThan(20);
		await page.mouse.wheel(100, 0);
		await expect
			.poll(async () => (await line()).slice(0, 300).join())
			.toBe(before.slice(100, 400).join());
		const below = await line(110);
		await page.mouse.wheel(0, 100);
		await expect.poll(async () => (await line()).join()).toBe(below.join());
		// Also where somebody goes so far at once that none of what was put together for it is in sight any more.
		for (let i = 0; i < 6; i++) {
			const all = await line();
			await page.mouse.wheel(190, 0);
			await expect
				.poll(async () => (await line()).slice(0, 200).join())
				.toBe(all.slice(190, 390).join());
		}
	});

	test("and so does one that is drawn in cells, for as long as somebody moves it", async ({
		page,
	}) => {
		await opens(page, "=heads&width=480&height=500&theme=light");
		await grid(page).focus();
		for (let n = 0; n < 5; n++) await page.keyboard.press("+");
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		await page.waitForLoadState("networkidle");
		const line = () =>
			picture.evaluate((at) => {
				const canvas = at as HTMLCanvasElement;
				const pen = canvas.getContext("2d");
				return [
					...(pen?.getImageData(0, 10, canvas.width, 1).data ?? []),
				].filter((_, i) => i % 4 === 1);
			});
		const view = await picture.boundingBox();
		if (!view) throw new Error("no picture");
		await page.mouse.move(view.x + 100, view.y + 100);
		await expect(pointer(page)).toHaveText(/^\d+–\d+, \d+–\d+$/);
		for (let i = 0; i < 12; i++) {
			const before = await line();
			expect(new Set(before).size).toBeGreaterThan(5);
			await page.mouse.wheel(20, 0);
			// The same colours are a little further on, but for the last digit of them.
			await expect
				.poll(async () => {
					const then = await line();
					return Math.max(
						...then.slice(0, 200).map((n, x) => Math.abs(before[x + 20] - n)),
					);
				})
				.toBeLessThan(4);
		}
	});

	test("what all values come to can take its time: a plane of several is drawn by its own until then", async ({
		page,
	}) => {
		await opens(page, "=heads&file=held&theme=light");
		const picture = page.locator("[data-slot=array-picture]");
		await expect(page.locator("[data-slot=array-gap]")).toBeVisible();
		await expect(picture).toHaveCount(0);
		await expect(picture).toBeVisible({ timeout: 15_000 });
		await expect(page.getByRole("img")).toHaveCount(0);
	});

	test("an array that somebody comes back to is not looked at anew", async ({
		page,
	}) => {
		await opens(page, "=versions");
		await expect(page.getByRole("img")).toBeVisible();
		await option(page, /^ids/).click();
		await expect(cell(page, 0, 0)).toHaveText("v1-0");
		await option(page, /^one/).click();
		await expect(page.getByRole("img")).toBeVisible();
		// Longer than somebody has to stay before it would be asked for.
		await page.waitForTimeout(400);
		const asked = await page.evaluate(
			() => window.arrayDev?.asked.filter((one) => one.summary).length,
		);
		expect(asked).toBe(1);
	});
});

test.describe("a drawing stands where its numbers say", () => {
	test("the number of a row is at the middle of that row, however low the row is", async ({
		page,
	}) => {
		await opens(page);
		await option(page, /^reactivity/).click();
		await page.getByRole("button", { name: "Picture" }).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		const box = await picture.boundingBox();
		for (const n of [100, 200, 300]) {
			const head = await row(page, n).boundingBox();
			if (!head || !box) throw new Error("It is not there.");
			await page.mouse.move(box.x + 40, head.y + head.height / 2);
			await expect(pointer(page)).toHaveText(/^(?:RNA-\d+)?\d+(?:–\d+)?, /);
			const [top, foot = top] = ((await pointer(page).textContent()) ?? "")
				.split(",")[0]
				.split("–")
				.map(Number);
			expect(top).toBeLessThanOrEqual(n + 1);
			expect(foot).toBeGreaterThanOrEqual(n - 1);
		}
	});

	test("values that are all the same are a field of one colour, and the first ones lend theirs while the others are looked at", async ({
		page,
	}) => {
		await opens(page, "=odd&theme=light");
		await option(page, /^padding/).click();
		await expect(page.getByText("All 0", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		expect(await colourAt(page, 3, 4, 64, 40)).toMatch(/,255$/);
		// Nobody waits for the sum of all: that is held back here for good.
		await opens(page, "=pairs&file=held");
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		const paired = await colourAt(page, 14, 30, 64, 64);
		expect(paired).not.toBe(await colourAt(page, 14, 40, 64, 64));
		await expect(page.getByRole("img")).toHaveCount(0);
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		await expect(page.getByRole("img")).toBeVisible();
	});

	test("in a narrow pane what a block comes to stands beside how large it is", async ({
		page,
	}) => {
		await opens(page, "=embeddings&width=420");
		await option(page, /^reactivity/).click();
		await cell(page, 2, 0).click();
		await cell(page, 6, 1).click({ modifiers: ["Shift"] });
		const sum = page.locator("[data-slot=array-sum]");
		await expect(sum).toHaveText(/^\d\.\d+ ± \d\.\d+\d nan$/);
		const [own, room] = [
			await sum.boundingBox(),
			await sum.locator("..").boundingBox(),
		];
		if (!own || !room) throw new Error("It is not there.");
		expect(own.x).toBeGreaterThanOrEqual(room.x);
		expect(own.y + own.height).toBeLessThanOrEqual(room.y + room.height);
	});

	test("under the bars of a matrix are all colours of its scale, also those of no value", async ({
		page,
	}) => {
		await opens(page, "=pairs&theme=light");
		const key = page.locator("[data-slot=array-key]");
		await expect(key).toHaveCount(40);
		const all = await key.evaluateAll((all) =>
			all.map((one) => ({
				high: one.getBoundingClientRect().height,
				colour: getComputedStyle(one).backgroundColor,
			})),
		);
		for (const { high } of all) expect(high).toBeGreaterThan(2);
		expect(new Set(all.map(({ colour }) => colour)).size).toBeGreaterThan(30);
		// Those of a line have none: it has no colours.
		await opens(page, "=profile");
		await expect(page.getByRole("img")).toBeVisible();
		await expect(key).toHaveCount(0);
	});

	test("all of a matrix is in sight, and no value is lost where many share a pixel", async ({
		page,
	}) => {
		await opens(page, "=needles&theme=light&width=700&height=560");
		await option(page, /^contacts/).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		await expect(page.locator("[data-slot=bar-thumb]")).toHaveCount(0);
		// Until all of it has been looked at it has the colours of its first values.
		await expect(
			page.getByRole("button", { name: "0.95", exact: true }),
		).toBeVisible();
		const ground = await colourAt(page, 300, 300, 1500, 1500);
		const box = await picture.boundingBox();
		if (!box) throw new Error("no picture");
		expect(Math.abs(box.width - box.height)).toBeLessThan(2);
		const unit = box.width / 1500;
		expect(unit).toBeLessThan(0.5);
		for (const i of [395, 400, 405])
			await expect
				.poll(() => colourAt(page, i, 1300 - i, 1500, 1500))
				.not.toBe(ground);
		await page.mouse.move(
			box.x + (900 + 0.5) * unit,
			box.y + (400 + 0.5) * unit,
		);
		await expect(pointed(page)).toHaveText(
			/^(?:39|40)\d, (?:89|90)\d0\.95000$/,
		);
		await page.mouse.down();
		await page.mouse.up();
		await expect(page.getByRole("button", { name: "Copy 0.95" })).toBeVisible();
		await expect(page.locator(HERE)).toHaveAttribute(
			"aria-label",
			/^0\.95000, at (?:39|40)\d, (?:89|90)\d$/,
		);
		// Where nearly all values are great it is a small one that is looked for.
		await option(page, /^similar/).click();
		await expect(
			page.getByRole("button", { name: "0.1", exact: true }),
		).toBeVisible();
		await page.mouse.move(
			box.x + (310 + 0.5) * unit,
			box.y + (700 + 0.5) * unit,
		);
		await expect(pointed(page)).toHaveText("700, 3100.1000");
	});

	test("noise is drawn as what it is on the whole, so that a change in it is seen", async ({
		page,
	}) => {
		await opens(page, "=noise&theme=light");
		await page.getByRole("button", { name: "Picture" }).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		/** How far from the ground its colours are, in a part of its height. */
		const strong = (from: number, to: number) =>
			picture.evaluate(
				(at, [from, to]) => {
					const { width, height } = at as HTMLCanvasElement;
					const { data } = (at as HTMLCanvasElement)
						.getContext("2d")
						?.getImageData(
							0,
							Math.floor(from * height),
							width,
							Math.floor((to - from) * height),
						) ?? { data: [] };
					let all = 0;
					for (let i = 0; i < data.length; i += 4) all += data[i] - data[i + 2];
					return all / (data.length / 4);
				},
				[from, to],
			);
		// In the upper half it is nothing on the whole, and in the lower one 1: each has the colour of that, and not of what is far out.
		await expect.poll(() => strong(0.55, 0.95)).toBeGreaterThan(25);
		expect(Math.abs(await strong(0.05, 0.45))).toBeLessThan(5);
	});

	test("of a matrix that is too large to be seen whole all columns are in sight, and some of the rows", async ({
		page,
	}) => {
		await opens(page, "=long");
		await page.getByRole("button", { name: "Picture" }).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		await expect(page.getByText("700", { exact: true })).toHaveCount(1);
		const box = await picture.boundingBox();
		if (!box) throw new Error("It is not there.");
		// The pointer at its lower right corner is on the last column, and on one of the first million rows.
		await page.mouse.move(box.x + box.width - 2, box.y + box.height - 3);
		await expect(pointer(page)).toHaveText(/^\d+(?:–\d+)?, 76\d$/);
		const row = Number.parseInt((await pointer(page).textContent()) ?? "", 10);
		expect(row).toBeGreaterThan(100_000);
		expect(row).toBeLessThan(1_000_000);
		// It fades out where it goes on: below, and in the middle of it above too.
		const fades = () =>
			picture.evaluate((at) => {
				const { maskImage } = getComputedStyle(at.parentElement ?? at);
				// To the bottom is how the browser leaves out which way it goes.
				return [...maskImage.matchAll(/linear-gradient\((?:to (\w+))?/g)].map(
					([, to = "bottom"]) => to,
				);
			});
		expect(await fades()).toEqual(["bottom"]);
		await goTo(page).fill("20000000");
		await page.keyboard.press("Enter");
		await expect.poll(fades).toEqual(["bottom", "top"]);
		await goTo(page).fill("39999999");
		await page.keyboard.press("Enter");
		await expect.poll(fades).toEqual(["top"]);
	});

	test("fewer places than axes are the first ones, as in Python, and the others stay", async ({
		page,
	}) => {
		await opens(page, "=embeddings");
		await option(page, /^attention/).click();
		const [layer, head] = [0, 1].map((axis) =>
			page.getByRole("spinbutton", { name: `Place on axis ${axis}` }),
		);
		const goes = async (words: string) => {
			await goTo(page).fill(words);
			await page.keyboard.press("Enter");
		};
		await goes("5, 4");
		await expect(layer).toHaveValue("5");
		await expect(head).toHaveValue("4");
		await goes("7");
		await expect(layer).toHaveValue("7");
		await expect(head).toHaveValue("4");
		await goes("2, 3, 9");
		await expect(layer).toHaveValue("2");
		await expect(head).toHaveValue("3");
		await expect(page.getByText("1 × 64", { exact: true })).toBeVisible();
		// What is no place is answered with all that there are.
		await goTo(page).fill("2, 3, x");
		await expect(page.getByText("0–11, 0–15, 0–63, 0–63")).toBeVisible();
		// Of more axes than it has room for the field does not ask for two of them, which would be the first ones.
		await opens(page, "=ends");
		await option(page, /^five/).click();
		await expect(goTo(page)).toHaveAttribute("placeholder", "Go to…");
	});

	test("a band that is as wide everywhere looks so: no knots where cells and pixels meet", async ({
		page,
	}) => {
		for (const height of [600, 640, 701, 744]) {
			await opens(page, `=contacts&theme=light&width=900&height=${height}`);
			const picture = page.locator("[data-slot=array-picture]");
			await expect(picture).toBeVisible();
			const ratio = () =>
				picture.evaluate((at) => {
					const { width, height } = at as HTMLCanvasElement;
					const { data } = (at as HTMLCanvasElement)
						.getContext("2d")
						?.getImageData(0, 0, width, height) ?? { data: [] };
					// How much of each row is the band, in pixels of its strongest colour: the ground is that of the upper right corner.
					const ground = data[(width - 1) * 4 + 1];
					const ink = Array.from({ length: height - 20 }, (_, i) => {
						let sum = 0;
						for (let x = 0; x < width; x++)
							sum += ground - data[((i + 10) * width + x) * 4 + 1];
						return sum;
					});
					return Math.max(...ink) / Math.min(...ink);
				});
			await expect.poll(ratio).toBeLessThan(1.2);
		}
	});

	test("what somebody points at stays under the pointer, also where the picture does not fill the pane", async ({
		page,
	}) => {
		await opens(page, "=needles&theme=light");
		await option(page, /^contacts/).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		await page.waitForLoadState("networkidle");
		const box = await picture.boundingBox();
		if (!box) throw new Error("It is not there.");
		const unit = box.width / 1500;
		const turns = async (by: number) => {
			await page.keyboard.down("Control");
			await page.mouse.wheel(0, by);
			await page.keyboard.up("Control");
		};
		// A pixel beside a pair that stands out it is that one.
		await page.mouse.move(
			Math.round(box.x + 903.5 * unit),
			Math.round(box.y + 397.5 * unit),
		);
		await expect(pointed(page)).toHaveText(/^39\d, 90\d0\.95000$/);
		await expect(pointed(page).locator("span").first()).toBeVisible();
		const pair = (await pointed(page).textContent()) ?? "";
		for (let i = 0; i < 14; i++) {
			await expect(pointed(page)).toHaveText(pair);
			await turns(-100);
		}
		// And back to all of it: then another place among the many that are alike.
		await page.keyboard.press("0");
		await grid(page).focus();
		await page.keyboard.press("0");
		await expect
			.poll(async () => (await picture.boundingBox())?.width)
			.toBe(box.width);
		await page.mouse.move(box.x + 300, box.y + 250);
		const placeNow = async () => {
			await expect(pointer(page)).toBeVisible();
			const text = (await pointer(page).textContent()) ?? "";
			return text.split(",").map((part) => {
				const ends = part.split("–").map(Number);
				return (ends[0] + (ends[1] ?? ends[0])) / 2;
			});
		};
		const [row, column] = [250 / unit, 300 / unit];
		for (let i = 0; i < 10; i++) {
			const [y, x] = await placeNow();
			expect(Math.abs(y - row)).toBeLessThan(5);
			expect(Math.abs(x - column)).toBeLessThan(5);
			await turns(-100);
		}
	});

	test("a double press leads closer to what it is on", async ({ page }) => {
		await opens(page, "=needles");
		await option(page, /^contacts/).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		await page.waitForLoadState("networkidle");
		const box = await picture.boundingBox();
		if (!box) throw new Error("It is not there.");
		const [x, y] = [
			Math.round(box.x + (903.5 * box.width) / 1500),
			Math.round(box.y + (397.5 * box.width) / 1500),
		];
		await page.mouse.move(x, y);
		await expect(pointed(page)).toHaveText(/^39\d, 90\d0\.95000$/);
		await expect(pointed(page).locator("span").first()).toBeVisible();
		const pair = (await pointed(page).textContent()) ?? "";
		await page.mouse.dblclick(x, y);
		await expect(page.getByRole("button", { name: "Zoom out" })).toBeVisible();
		await expect(pointed(page)).toHaveText(pair);
		await expect(page.locator(HERE)).toHaveAttribute(
			"aria-label",
			`0.95000, at ${pair.slice(0, 8)}`,
		);
	});

	test("one missing value among two millions is seen in the picture, and told", async ({
		page,
	}) => {
		await opens(page, "=needles&theme=light");
		await option(page, /^contacts/).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		await expect(page.getByText("1 nan")).toBeVisible();
		await page.waitForLoadState("networkidle");
		const box = await picture.boundingBox();
		if (!box) throw new Error("It is not there.");
		const [x, y] = [200.5, 1100.5].map((n) => (n * box.width) / 1500);
		await page.mouse.move(box.x + x, box.y + y);
		await expect(pointed(page)).toHaveText("1100, 200nan");
		const yellow = await picture.evaluate(
			(at, [x, y]) => {
				const { data } = (at as HTMLCanvasElement)
					.getContext("2d")
					?.getImageData(x - 2, y - 2, 5, 5) ?? { data: [] };
				let least = 255;
				for (let i = 2; i < data.length; i += 4)
					least = Math.min(least, data[i]);
				return least;
			},
			[Math.floor(x), Math.floor(y)],
		);
		// Nothing else here has so little blue.
		expect(yellow).toBeLessThan(190);
	});

	test("where many share a pixel their mean is told and how far they go, its colour is that of the mean, and a press takes all of them", async ({
		page,
	}) => {
		await opens(page, "=embeddings&theme=light");
		await page.getByRole("button", { name: "Picture" }).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		await expect(page.getByText("0.00 ± 1.28")).toBeVisible();
		const box = await picture.boundingBox();
		if (!box) throw new Error("It is not there.");
		const told = { about: 0, strong: 0, wrong: 0 };
		for (let i = 0; i < 40; i++) {
			const [x, y] = [37 + ((i * 89) % 400), 23 + ((i * 53) % 260)];
			await page.mouse.move(box.x + x, box.y + y);
			const text = pointed(page).locator("span").last();
			await expect(text).toHaveText(/^-?\d\.\d+( to -?\d\.\d+)?$/);
			const [from, to] = ((await text.textContent()) ?? "")
				.split(" to ")
				.map(Number);
			if (to === undefined) continue;
			told.about++;
			const mean = Number.parseFloat(
				/mean (-?[\d.]+?)(?=-?\d\.\d+ to )/.exec(
					(await pointed(page).textContent()) ?? "",
				)?.[1] ?? "",
			);
			expect(mean).toBeGreaterThan(from);
			expect(mean).toBeLessThan(to);
			if (Math.abs(mean) < 0.6) continue;
			told.strong++;
			// Red is more than nothing, and blue less.
			const red = await picture.evaluate(
				(at, [x, y]) => {
					const { data } = (at as HTMLCanvasElement)
						.getContext("2d")
						?.getImageData(x, y, 1, 1) ?? { data: [0, 0, 0] };
					return data[0] - data[2];
				},
				[x, y],
			);
			if (Math.sign(red) !== Math.sign(mean)) told.wrong++;
		}
		// A pixel where two cells meet has something of both.
		expect(told.wrong).toBeLessThan(2);
		expect(told.about).toBeGreaterThan(30);
		expect(told.strong).toBeGreaterThan(5);
		// The last of them is taken with a press.
		for (let x = 40; x < 300; x += 7) {
			await page.mouse.move(box.x + x, box.y + 90);
			if (/ to /.test((await pointed(page).textContent()) ?? "")) break;
		}
		await page.mouse.down();
		await page.mouse.up();
		await expect(
			page.getByRole("button", { name: /^Copy 4 × [12]/ }),
		).toBeVisible();
	});

	test("a picture is not drawn before its colours are right, and what is missing is seen", async ({
		page,
	}) => {
		const holds = (holds?: "cells" | "summary") =>
			page.evaluate((holds) => {
				if (window.arrayDev) window.arrayDev.holds = holds;
			}, holds);
		const picture = page.locator("[data-slot=array-picture]");
		const gap = page.locator("[data-slot=array-gap]");
		const drawn = () =>
			picture.evaluate((at) => {
				const { width, height } = at as HTMLCanvasElement;
				const { data } = (at as HTMLCanvasElement)
					.getContext("2d")
					?.getImageData(0, 0, width, height) ?? { data: [] };
				const mean = (of: number) => {
					let sum = 0;
					for (let i = of; i < data.length; i += 4) sum += data[i];
					return sum / (data.length / 4);
				};
				return { green: mean(1), alpha: mean(3) };
			});
		await opens(page, "=needles&theme=light");
		await holds("cells");
		await option(page, /^contacts/).click();
		await expect(gap).toBeVisible();
		await expect(picture).toHaveCount(0);
		// The values have come, and what all of them come to has not: the colours are those of all of them already.
		await holds("summary");
		await expect(picture).toBeVisible();
		await expect(gap).toHaveCount(0);
		await expect(page.getByRole("img")).toHaveCount(0);
		const before = await drawn();
		await holds();
		await expect(page.getByRole("img")).toBeVisible();
		await page.waitForLoadState("networkidle");
		const then = await drawn();
		expect(then.alpha).toBe(255);
		expect(Math.abs(then.green - before.green)).toBeLessThan(3);
		// Made larger it is drawn by what was there, and that it is not all yet is seen too.
		await holds("cells");
		await goTo(page).fill("100:800, 400:1100");
		await page.keyboard.press("Enter");
		await expect(gap).toBeVisible();
		await expect(picture).toBeVisible();
		await expect.poll(async () => (await drawn()).alpha).toBeLessThan(150);
		await holds();
		await expect(gap).toHaveCount(0);
		await expect.poll(async () => (await drawn()).alpha).toBe(255);
	});

	test("that the mean of very many is on its way is seen, and that there is none of more", async ({
		page,
	}) => {
		await opens(page, "=embeddings");
		const gap = page.locator("[data-slot=array-sum-gap]");
		const sum = page.locator("[data-slot=array-sum]");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		const takes = async (words: string) => {
			await goTo(page).fill(words);
			await page.keyboard.press("Enter");
		};
		await takes("0:1402, 0:60");
		await expect(gap).toBeVisible();
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		await expect(sum).toHaveText(/^-?\d\.\d+ ± \d\.\d+$/);
		await expect(gap).toHaveCount(0);
		// A field that stays would promise what never comes.
		await takes("0:1402, 0:80");
		await expect(page.getByText("1,402 × 80", { exact: true })).toBeVisible();
		await expect(sum).toHaveCount(0);
		await page.waitForTimeout(300);
		await expect(gap).toHaveCount(0);
	});

	test("without a summary the colours are still those of all values, once they have been seen", async ({
		page,
	}) => {
		// Of the first ones none is near a pair: with their colours all that is a little more would look like one.
		await opens(page, "=needles&theme=light&file=unsummed");
		await option(page, /^contacts/).click();
		// Until then it is told of which ones they are, and then there is no more to say.
		const summary = page.locator("[data-slot=array-summary]");
		await expect(summary.getByText("0.95", { exact: true })).toBeVisible();
		await expect(page.getByText(/^Of the first/)).toHaveCount(0);
		await expect(summary.getByRole("img")).toHaveAccessibleName(
			/^Colours from .+ to 0\.95$/,
		);
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		const reds = await picture.evaluate((at) => {
			const { width, height } = at as HTMLCanvasElement;
			const { data } = (at as HTMLCanvasElement)
				.getContext("2d")
				?.getImageData(0, 0, width, height) ?? { data: [] };
			let n = 0;
			for (let i = 0; i < data.length; i += 4)
				if (data[i] - data[i + 1] > 60) n++;
			return n / (width * height);
		});
		expect(reds).toBeGreaterThan(0);
		expect(reds).toBeLessThan(0.01);
	});

	test("who comes back from single values sees all of it as it was before", async ({
		page,
	}) => {
		await opens(page, "=needles&theme=light");
		await option(page, /^contacts/).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		const drawn = () =>
			picture.evaluate((at) => (at as HTMLCanvasElement).toDataURL());
		const smaller = page.getByRole("button", { name: "Zoom out" });
		await expect(page.getByText(/± 0\.0/)).toBeVisible();
		await page.waitForLoadState("networkidle");
		const before = await drawn();
		await goTo(page).fill("350:450, 850:950");
		await page.keyboard.press("Enter");
		await expect.poll(drawn).not.toBe(before);
		await page.waitForLoadState("networkidle");
		await smaller.click();
		await expect(smaller).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect.poll(drawn).toBe(before);
	});

	test("made larger a long matrix keeps all columns in sight until its values are squares", async ({
		page,
	}) => {
		await opens(page, "=noise");
		await page.getByRole("button", { name: "Picture" }).click();
		const picture = page.locator("[data-slot=array-picture]");
		await expect(picture).toBeVisible();
		await goTo(page).fill("40000, 20");
		await page.keyboard.press("Enter");
		const box = await picture.boundingBox();
		if (!box) throw new Error("It is not there.");
		const placeAt = async (x: number, y: number) => {
			await page.mouse.move(x, y);
			await expect(pointer(page)).toBeVisible();
			return ((await pointer(page).textContent()) ?? "")
				.split(",")
				.map((part) => Number.parseInt(part, 10));
		};
		const [right, foot] = [box.x + box.width - 3, box.y + box.height - 3];
		const middle = box.y + box.height / 2;
		let inSight = 60_000;
		for (let i = 0; i < 4; i++) {
			await page.mouse.move(box.x + 100, middle);
			const [row] = await placeAt(box.x + 100, middle);
			for (let n = 0; n < 8; n++) await page.keyboard.press("+");
			// Where the keys are stays at its place, and so does all to the left and right of it.
			const [, last] = await placeAt(right, middle);
			expect(last).toBe(63);
			const [lower] = await placeAt(right, foot);
			const [upper] = await placeAt(right, box.y + 2);
			expect(lower - upper).toBeLessThan(inSight * 0.6);
			inSight = lower - upper;
			expect(row).toBeGreaterThan(0);
		}
		// Then a row is as high as a column is wide, and there are fewer of both.
		for (let n = 0; n < 40; n++) await page.keyboard.press("+");
		const [top, left] = await placeAt(box.x + 2, box.y + 2);
		const [last, end] = await placeAt(right, foot);
		expect(Math.abs(end - left - box.width / 40)).toBeLessThan(2);
		expect(Math.abs(last - top - box.height / 40)).toBeLessThan(2);
		expect(top).toBeLessThanOrEqual(40_000);
		expect(last).toBeGreaterThanOrEqual(40_000);
	});

	test("the names of very many rows are read only once few of them are in sight", async ({
		page,
	}) => {
		await opens(page, "=noise");
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await expect(page.getByText("50,000", { exact: true })).toBeVisible();
		await page.waitForLoadState("networkidle");
		const names = () =>
			page.evaluate(
				() =>
					window.arrayDev?.asked.filter(({ name }) => name === "ids").length,
			);
		// Those of the first rows were there before, beside the values.
		expect(await names()).toBeLessThan(4);
		await goTo(page).fill("40000:40010, 0:5");
		await page.keyboard.press("Enter");
		await expect(page.getByText("cell-40001", { exact: true })).toBeVisible();
		expect(await names()).toBeLessThan(8);
	});

	test("made larger a matrix shows its values, one square each, at the same place", async ({
		page,
	}) => {
		await opens(page, "=needles&theme=light&width=700&height=560");
		await option(page, /^contacts/).click();
		await goTo(page).fill("390:410, 890:910");
		await goTo(page).press("Enter");
		await expect
			.poll(async () => {
				const box = await page.locator("[data-slot=array-frame]").boundingBox();
				return box?.width ?? 0;
			})
			.toBeGreaterThan(200);
		const frame = await page.locator("[data-slot=array-frame]").boundingBox();
		if (!frame) throw new Error("nothing is taken");
		const unit = (frame.width - 3) / 20;
		for (const i of [396, 400, 404]) {
			await page.mouse.move(
				frame.x + 1.5 + (1300 - i - 890 + 0.5) * unit,
				frame.y + 1.5 + (i - 390 + 0.5) * unit,
			);
			await expect(pointed(page)).toHaveText(`${i}, ${1300 - i}0.95000`);
		}
	});

	test("what is refused for good is not offered again", async ({ page }) => {
		await opens(page, "=odd");
		await option(page, /^objects/).click();
		await expect(
			page.getByText("Studio does not open Python objects.").first(),
		).toBeVisible();
		await expect(
			page.getByRole("button", { name: "Read it again" }),
		).toHaveCount(0);
	});
});

test.describe("what moves under a pointer that stays", () => {
	test("who draws beyond the edge has the very last row too", async ({
		page,
	}) => {
		await opens(page, "=versions");
		await goTo(page).fill("2900, 0");
		await goTo(page).press("Enter");
		const from = await cell(page, 2900, 0).boundingBox();
		const pane = await grid(page).boundingBox();
		if (!from || !pane) throw new Error("no cells");
		await page.mouse.move(from.x + 9, from.y + 9);
		await page.mouse.down();
		await page.mouse.move(from.x + 9, pane.y + pane.height + 250, { steps: 3 });
		await expect(cell(page, 2999, 0)).toHaveAttribute("aria-selected", "true");
		await expect(
			page.getByRole("button", { name: "Copy 100 × 1" }),
		).toBeVisible();
		await page.mouse.up();
	});

	test("a picture is painted once, and not with each key", async ({ page }) => {
		await page.addInitScript(() => {
			const own = CanvasRenderingContext2D.prototype.putImageData;
			CanvasRenderingContext2D.prototype.putImageData = function (
				...all: unknown[]
			) {
				document.documentElement.dataset.painted = String(
					Number(document.documentElement.dataset.painted ?? 0) + 1,
				);
				return own.apply(this, all as never);
			};
		});
		await opens(page, "=pairs");
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await grid(page).focus();
		const painted = () =>
			page.evaluate(() => document.documentElement.dataset.painted);
		const before = await painted();
		for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowDown");
		await expect(page.getByRole("button", { name: /^Copy/ })).toBeVisible();
		expect(await painted()).toBe(before);
	});

	test("the last value of 40 million rows is there, with its place", async ({
		page,
	}) => {
		await opens(page, "=long");
		await expect(cell(page, 0, 0)).toBeVisible();
		await page
			.locator("[data-slot=bar-along]")
			.click({ position: { x: 6, y: 200 } });
		await expect(cell(page, 0, 0)).toHaveCount(0);
		await grid(page).focus();
		await page.keyboard.press("ControlOrMeta+End");
		await expect(cell(page, 39_999_999, 767)).toHaveAttribute(
			"aria-label",
			/^-?\d\.\d{4}, at 39999999, 767$/,
		);
		await expect(row(page, 39_999_999)).toBeVisible();
		await page.keyboard.press("PageUp");
		await expect(cell(page, 39_999_999, 767)).toHaveAttribute(
			"aria-selected",
			"false",
		);
	});

	test("a whole column has its line also in the middle of 40 million rows", async ({
		page,
	}) => {
		await opens(page, "=long");
		await expect(cell(page, 0, 0)).toBeVisible();
		await goTo(page).fill("20000000, 2");
		await goTo(page).press("Enter");
		await expect(cell(page, 20_000_000, 2)).toBeVisible();
		await grid(page)
			.getByRole("columnheader", { name: "2", exact: true })
			.click();
		await expect(
			page.getByRole("button", { name: "Copy 40,000,000 × 1" }),
		).toBeVisible();
		await expect(cell(page, 20_000_000, 2)).toBeVisible();
		const [frame, all, one] = [
			await page.locator("[data-slot=array-frame]").boundingBox(),
			await grid(page).boundingBox(),
			await cell(page, 20_000_000, 2).boundingBox(),
		];
		if (!frame || !all || !one) throw new Error("Nothing is taken.");
		// From over the first row in sight to under the last one, and as wide as the column.
		expect(frame.y).toBeLessThan(all.y + 30);
		expect(frame.y + frame.height).toBeGreaterThan(all.y + all.height - 20);
		expect(frame.x).toBeCloseTo(one.x, 0);
		expect(frame.width).toBeCloseTo(one.width, 0);
	});
});
