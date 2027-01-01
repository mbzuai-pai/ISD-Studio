// What the table viewer makes of the rows that it gets (`src/viewers/table/table.ts` and `pages.ts`), without a page.
import { expect, test } from "@playwright/test";
import { over } from "../src/viewers/table/Cell";
import { PAGE, Pages } from "../src/viewers/table/pages";
import {
	type Block,
	copyOf,
	foundIn,
	isSequence,
	lastBefore,
	namedSo,
	nameOf,
	nearTo,
	pieces,
	type ReadTable,
	shortened,
	sizeText,
	spanOf,
	type TablePage,
	takenOf,
	turned,
} from "../src/viewers/table/table";

const cells = (top: number, left: number, foot = top, right = left): Block => ({
	from: { at: top, column: left },
	to: { at: foot, column: right },
});

test("a block is the same from whichever corner it was drawn", () => {
	const span = { top: 3, foot: 7, left: 1, right: 4 };
	expect(spanOf(cells(7, 1, 3, 4), 99, 9)).toEqual(span);
	expect(spanOf(cells(3, 4, 7, 1), 99, 9)).toEqual(span);
	const rows = { ...cells(7, 1, 3, 4), of: "rows" } as const;
	expect(spanOf(rows, 99, 9)).toEqual({ ...span, left: 0, right: 8 });
	const columns = { ...rows, of: "columns" } as const;
	expect(spanOf(columns, 99, 9)).toEqual({ ...span, top: 0, foot: 98 });
});

test("several blocks are taken as one, each cell once, and only what was taken", () => {
	expect(takenOf([], 99, 9)).toBeUndefined();
	// Two that lie over each other, and one apart.
	const taken = takenOf(
		[cells(2, 0, 5, 1), cells(4, 1, 7, 3), cells(20, 8)],
		99,
		9,
	);
	expect(taken).toEqual({
		parts: [
			{ top: 2, foot: 3, columns: [0, 1] },
			{ top: 4, foot: 5, columns: [0, 1, 2, 3] },
			{ top: 6, foot: 7, columns: [1, 2, 3] },
			{ top: 20, foot: 20, columns: [8] },
		],
		columns: [0, 1, 2, 3, 8],
		rows: 7,
		cells: 4 + 8 + 6 + 1,
		of: "cells",
	});
});

test("how much is taken is said in rows, in columns or in cells", () => {
	const said = (blocks: Block[], columns = 9) => {
		const taken = takenOf(blocks, 12_480, columns);
		return taken && sizeText(taken);
	};
	expect(said([cells(0, 0)])).toBe("1 cell");
	expect(said([cells(0, 0, 5, 3)])).toBe("24 cells");
	expect(said([{ ...cells(0, 0), of: "rows" }])).toBe("1 row");
	expect(said([{ ...cells(12_479, 0, 0, 0), of: "rows" }])).toBe("12,480 rows");
	expect(said([{ ...cells(0, 2), of: "columns" }])).toBe("1 column");
	const both = [cells(0, 2), cells(0, 5)];
	expect(said(both.map((one) => ({ ...one, of: "columns" })))).toBe(
		"2 columns",
	);
	// All cells of a row are a row, unless there is only one.
	expect(said([cells(3, 0, 4, 8)])).toBe("2 rows");
	expect(said([cells(3, 0, 4, 0)], 1)).toBe("2 cells");
});

test("a name pressed again turns the order, and then leaves it to the file", () => {
	const up = turned({ find: "x" }, 2);
	expect(up).toEqual({ sort: 2, find: "x" });
	const down = turned(up, 2);
	expect(down).toEqual({ sort: 2, down: true, find: "x" });
	expect(turned(down, 2)).toEqual({ find: "x" });
	expect(turned(down, 3)).toEqual({ sort: 3, find: "x" });
});

test("a measure is shown with six digits, and nothing else is changed", () => {
	for (const [text, shown] of [
		["21751.3204", "21751.3"],
		["0.8886016071938435", "0.888602"],
		["3.352703", "3.35270"],
		["-2.359101", "-2.35910"],
		["0.00012345678", "0.000123457"],
		["0.000001494387680562", "1.49439e-6"],
		["1.4675737124985498e-38", "1.46757e-38"],
		["1.23456789e+10", "1.23457e+10"],
		// What stands before the point is somebody's count.
		["1234567.891", "1234567.9"],
	])
		expect(shortened(text), text).toBe(shown);
	for (const text of [
		"",
		"NA",
		"1200",
		"2999999",
		"12345678901",
		"2.446",
		"0.011506",
		"0.000000",
		"0.00000000",
		"1.5e-7",
		"1.2345678e-400",
		"1.2345678e400",
		"1234567890123456.25",
		"1.2345678 nM",
		"2027.01.01",
	])
		expect(shortened(text), text).toBe(text);
});

test("what was looked for is found in a cell, in capitals or not", () => {
	const found = (text: string, find: string) =>
		pieces(text, find).map(({ text, isFound }) =>
			isFound ? `[${text}]` : text,
		);
	expect(found("RNA-2002", "20")).toEqual(["RNA-", "[20]", "02"]);
	expect(found("tRNA rna", "RNA")).toEqual(["t", "[RNA]", " ", "[rna]"]);
	expect(found("aaa", "aa")).toEqual(["[aa]", "a"]);
	expect(found("RNA", "x")).toEqual(["RNA"]);
	expect(found("", "x")).toEqual([""]);
	// A letter that is two when it is small: no place could be told.
	expect(found("İx", "x")).toEqual(["İx"]);
	expect(pieces("abab", "b").map(({ from }) => from)).toEqual([0, 1, 2, 3]);
});

test("a cell in which only what is not shown was found is marked as a whole", () => {
	const isFound = (shown: string, whole: string, find: string) =>
		foundIn(shown, whole, find).map(({ text, isFound }) => [text, isFound]);
	expect(isFound("0.888602", "0.88860160719", "60160")).toEqual([
		["0.888602", true],
	]);
	expect(isFound("0.888602", "0.88860160719", "0.88")).toEqual([
		["0.88", true],
		["8602", false],
	]);
	expect(isFound("0.888602", "0.88860160719", "7.7")).toEqual([
		["0.888602", false],
	]);
});

test("cells are copied as the file has them, and none of them becomes a formula", () => {
	const { text, html } = copyOf(
		["rna_id", "p <adj>"],
		[
			["RNA-001", "0.8886016071938435"],
			["=SUM(A1)", "-4"],
			["two\nlines\tand", ""],
		],
	);
	expect(text).toBe(
		"rna_id\tp <adj>\nRNA-001\t0.8886016071938435\n'=SUM(A1)\t-4\ntwo lines and\t",
	);
	expect(html).toContain("<thead>");
	expect(html).toContain(">p &lt;adj&gt;</th>");
	expect(html).toContain(">'=SUM(A1)</td>");
	expect(html).not.toContain("<adj>");
	const plain = copyOf(undefined, [["a", "b"]]);
	expect(plain.text).toBe("a\tb");
	expect(plain.html).not.toContain("<thead>");
});

test("the words are copied with their spaces, and only what would break the table is one", () => {
	const { text } = copyOf(undefined, [["a  b ", "c\td\r\ne"]]);
	expect(text).toBe("a  b \tc d e");
});

test("more than a letter can hold is copied as text alone", () => {
	const rows = Array.from({ length: 2001 }, () => Array<string>(100).fill("1"));
	expect(copyOf(undefined, rows).html).toBeUndefined();
	expect(copyOf(undefined, rows).text).toHaveLength(2001 * 200 - 1);
	expect(copyOf(undefined, rows.slice(1)).html).toContain("<td");
});

test("a text that is cut short begins where the word is", () => {
	const text = "ACGUACGUACGUGGGCCC";
	expect(nearTo(text, undefined, 8)).toBe(text);
	expect(nearTo(text, "acg", 8)).toBe(text);
	expect(nearTo(text, "GGG", 8)).toBe("…ACGUGGGCCC");
	expect(nearTo(text, "GGG", 30)).toBe(text);
	expect(nearTo(text, "x", 8)).toBe(text);
});

test("columns are found by their names, and one without a name is still called something", () => {
	const columns = ["rna_id", "", "Sample_25", "sample_250"].map((name) => ({
		name,
		kind: "text" as const,
		longest: 1,
	}));
	expect(namedSo(columns, "SAMPLE_25")).toEqual([2, 3]);
	expect(namedSo(columns, "x")).toEqual([]);
	expect(nameOf(columns, 0)).toBe("rna_id");
	expect(nameOf(columns, 1)).toBe("Column 2");
});

test("what is larger than its cell covers others as a whole, on the left and then on the right", () => {
	const edges = [50, 150, 200, 260, 400];
	const pane = [50, 500] as const;
	const at = { left: 200, width: 60 };
	expect(over(at, 60, pane, edges)).toEqual(at);
	expect(over(at, 61, pane, edges)).toEqual({ left: 150, width: 110 });
	expect(over(at, 111, pane, edges)).toEqual({ left: 50, width: 210 });
	// On the left there is no more room, and in the end there is none at all.
	expect(over(at, 211, pane, edges)).toEqual({ left: 50, width: 350 });
	expect(over(at, 999, pane, edges)).toEqual({ left: 50, width: 450 });
	expect(over(at, 100, [200, 500], edges)).toEqual({ left: 200, width: 200 });
});

test("sequences and pairs are told from words", () => {
	expect(isSequence(["ACGUACGUA", "", "nnacguacgu"])).toBe(true);
	expect(isSequence(["((((....))))"])).toBe(true);
	for (const cells of [
		[],
		["", ""],
		["ACGU"],
		["ACGUACGUA", "tRNA"],
		["GATTACA cat"],
	])
		expect(isSequence(cells), cells.join()).toBe(false);
});

test("the column at a place is the last that begins before it", () => {
	const begins = [0, 100, 180, 400];
	for (const [at, column] of [
		[-5, 0],
		[0, 0],
		[99, 0],
		[100, 1],
		[399, 2],
		[9000, 3],
	])
		expect(lastBefore(begins, at), String(at)).toBe(column);
});

/** A file of so many rows, whose answers come when they are told to. */
function file(total: number, { most = PAGE, cutAt = -1, isLong = false } = {}) {
	const asked: {
		from: number;
		whole?: boolean;
		gives: (version?: number) => void;
		fails: () => void;
	}[] = [];
	const page = (
		from: number,
		limit: number,
		version = 1,
		whole = false,
	): TablePage => ({
		ref: { uri: `isd://studio/artifact/5?v=${version}` },
		state: "current",
		notes: [],
		columns: [{ name: "n", kind: "number", longest: 5 }],
		rows_in_file: total,
		total,
		from,
		at: null,
		rows: Array.from(
			{ length: Math.max(0, Math.min(limit, most, total - from)) },
			(_, i) => ({
				row: from + i + 1,
				cells: [String(from + i), whole ? "all of it" : "some"],
				...(from + i === cutAt && (!whole || isLong) && { cut: [1] }),
			}),
		),
	});
	const read: ReadTable = ({ from = 0, limit, whole }) =>
		new Promise((done, fails) => {
			asked.push({
				from,
				whole,
				gives: (version) => done(page(from, limit, version, whole)),
				fails: () => fails(new Error("The file cannot be read.")),
			});
		});
	let others = 0;
	const pages = new Pages(read, {}, page(0, PAGE), () => {
		others++;
	});
	return {
		pages,
		asked,
		froms: () => asked.map(({ from }) => from),
		others: () => others,
	};
}
const settle = () => new Promise((done) => setTimeout(done));

test("rows are asked for once, a page at a time, when they are wanted", async () => {
	const { pages, asked, froms } = file(5000);
	expect(pages.rowAt(0)?.row).toBe(1);
	pages.wants(0, 30);
	expect(froms()).toEqual([]);
	let heard = 0;
	const leaves = pages.subscribe(() => heard++);
	pages.wants(190, 220);
	pages.wants(191, 221);
	expect(froms()).toEqual([200]);
	expect(pages.rowAt(220)).toBeUndefined();
	asked[0].gives();
	await settle();
	expect(pages.rowAt(220)?.cells[0]).toBe("220");
	expect(heard).toBe(1);
	expect(pages.version()).toBe(1);
	leaves();
	pages.again();
	expect(heard).toBe(1);
	expect(froms()).toEqual([200]);
});

test("what was only passed by is not asked for", async () => {
	const { pages, asked, froms } = file(100_000);
	for (let at = 400; at <= 40_000; at += 400) pages.wants(at, at + 30);
	expect(froms()).toEqual([400, 800]);
	asked[0].gives();
	await settle();
	expect(froms()).toEqual([400, 800, 40_000]);
});

test("where a page comes with fewer rows, the rest is asked for next", async () => {
	const { pages, asked, froms } = file(5000, { most: 50 });
	pages.wants(200, 290);
	asked[0].gives();
	await settle();
	expect(froms()).toEqual([200, 250]);
	asked[1].gives();
	await settle();
	expect(pages.rowAt(290)?.row).toBe(291);
	expect(froms()).toEqual([200, 250]);
});

test("rows that do not come say why, and are not asked for again until somebody wants it", async () => {
	const { pages, asked, froms } = file(5000);
	pages.wants(600, 630);
	asked[0].fails();
	await settle();
	expect(pages.failure).toBe("The file cannot be read.");
	pages.wants(600, 630);
	expect(froms()).toEqual([600]);
	pages.again();
	expect(pages.failure).toBeUndefined();
	expect(froms()).toEqual([600, 600]);
	asked[1].fails();
	await settle();
	// Elsewhere it is tried without being told to.
	pages.wants(1000, 1030);
	expect(pages.failure).toBeUndefined();
	expect(froms()).toEqual([600, 600, 1000]);
});

test("rows far from what is seen are let go", async () => {
	const { pages, asked } = file(100_000);
	for (let at = 200; at < 11_000; at += 200) {
		pages.wants(at, at + 20);
		asked.at(-1)?.gives();
		await settle();
	}
	expect(pages.rowAt(0)).toBeUndefined();
	expect(pages.rowAt(10_800)?.row).toBe(10_801);
});

test("a stretch is read as a whole, with the rows that are here already", async () => {
	const { pages, asked, froms } = file(450);
	const all = pages.all(150, 449, [0]);
	await settle();
	expect(froms()).toEqual([200]);
	asked[0].gives();
	await settle();
	asked[1].gives();
	expect((await all).map(({ row }) => row)).toEqual(
		Array.from({ length: 300 }, (_, i) => i + 151),
	);
});

test("a cell that was given only in part is read as a whole before it is copied, and only where it is wanted", async () => {
	const { pages, asked } = file(450, { cutAt: 3 });
	expect(await pages.all(0, 5, [0])).toHaveLength(6);
	expect(asked).toHaveLength(0);
	const all = pages.all(0, 5, [1]);
	await settle();
	expect(asked.map(({ from, whole }) => [from, whole])).toEqual([[3, true]]);
	asked[0].gives();
	expect((await all).map(({ cells }) => cells[1])).toEqual([
		"some",
		"some",
		"some",
		"all of it",
		"all of it",
		"all of it",
	]);
	// One that is too long for any answer is not copied in part.
	const other = file(450, { cutAt: 3, isLong: true });
	const fails = other.pages.all(0, 5, [0, 1]);
	await settle();
	other.asked[0].gives();
	await expect(fails).rejects.toThrow("A cell in it is too long.");
});

test("rows of another version of the file are never mixed with these", async () => {
	const { pages, asked, others } = file(5000);
	pages.wants(600, 630);
	asked[0].gives(2);
	await settle();
	expect(others()).toBe(1);
	expect(pages.rowAt(600)).toBeUndefined();
});
