// What the table viewer makes of the rows that it gets (`src/viewers/table/table.ts` and `pages.ts`), without a page.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import {
	type Block,
	blockOf,
	isWithin,
	rowsAt,
	type Span,
	sizeText,
	spanOf,
	takenOf,
	without,
} from "../src/viewers/table/blocks";
import { PAGE, Pages } from "../src/viewers/table/pages";
import {
	type Column,
	copyOf,
	isFound,
	isSequence,
	lastBefore,
	meant,
	namedSo,
	nameOf,
	nearTo,
	oneLine,
	pieces,
	type ReadTable,
	shortened,
	type TablePage,
	turned,
} from "../src/viewers/table/table";
import { keysOf, textOf } from "../src/viewers/table/widths";

const cells = (top: number, left: number, foot = top, right = left): Block => ({
	from: { at: top, column: left },
	to: { at: foot, column: right },
});
const many = { total: 99, columns: 9 };

test("a block is the same from whichever corner it was drawn", () => {
	const span = { top: 3, foot: 7, left: 1, right: 4 };
	expect(spanOf(cells(7, 1, 3, 4), many)).toEqual(span);
	expect(spanOf(cells(3, 4, 7, 1), many)).toEqual(span);
	const rows = { ...cells(7, 1, 3, 4), of: "rows" } as const;
	expect(spanOf(rows, many)).toEqual({ ...span, left: 0, right: 8 });
	const columns = { ...rows, of: "columns" } as const;
	expect(spanOf(columns, many)).toEqual({ ...span, top: 0, foot: 98 });
});

test("several blocks are taken as one, each cell once, and only what was taken", () => {
	expect(takenOf([], many)).toBeUndefined();
	// Two that lie over each other, and one apart.
	const taken = takenOf(
		[cells(2, 0, 5, 1), cells(4, 1, 7, 3), cells(20, 8)],
		many,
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
		isNamed: false,
	});
});

test("how much is taken is said in rows, in columns or in cells", () => {
	const said = (blocks: Block[], columns = 9) => {
		const taken = takenOf(blocks, { total: 12_480, columns });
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
});

test("the names go with whole rows and whole columns, and with a block that holds them", () => {
	const isNamed = (...blocks: Block[]) => takenOf(blocks, many)?.isNamed;
	const row = { ...cells(3, 4), of: "rows" } as const;
	expect(isNamed(cells(3, 4, 5, 6))).toBe(false);
	expect(isNamed(row)).toBe(true);
	expect(isNamed(cells(7, 2), cells(3, 0, 4, 8))).toBe(true);
	// One that was drawn from a name, or up to it.
	const from = { at: -1, column: 2 };
	const to = { at: 4, column: 5 };
	const block = { top: 0, foot: 4, columns: [2, 3, 4, 5] };
	for (const one of [blockOf(from, to), blockOf(to, from)]) {
		const taken = takenOf([one], many);
		expect(taken).toMatchObject({ parts: [block], rows: 5, cells: 20 });
		expect(taken).toMatchObject({ of: "cells", isNamed: true });
	}
	// Along the names it is whole columns.
	const along = blockOf(from, { at: -1, column: 4 });
	expect(along.of).toBe("columns");
	expect(takenOf([along], many)).toMatchObject({ of: "columns", rows: 99 });
	// Without its first row, they still belong to the rest of it; and with nothing else a name is nothing that is taken.
	const first = spanOf(cells(0, 2, 0, 5), many);
	expect(
		takenOf(without([blockOf(from, to)], first, many), many),
	).toMatchObject({
		parts: [{ top: 1, foot: 4, columns: [2, 3, 4, 5] }],
		isNamed: true,
	});
	const last = spanOf(cells(0, 5, 4, 5), many);
	expect(takenOf(without([blockOf(from, to)], last, many), many)).toMatchObject(
		{
			columns: [2, 3, 4],
			isNamed: true,
		},
	);
	const top = blockOf(from, { at: 0, column: 5 });
	expect(without([top], first, many)).toEqual([]);
	// Nor do they go over to what is taken beside it.
	const other = cells(7, 7);
	expect(without([top, other], first, many)).toEqual([other]);
	// A row without one of its cells, and a column, still have theirs.
	const column = { ...cells(0, 2), of: "columns" } as const;
	for (const one of [row, column]) {
		const left = without([one], spanOf(cells(3, 2), many), many);
		expect(takenOf(left, many)).toMatchObject({ of: "cells", isNamed: true });
	}
	expect(
		takenOf(without([cells(3, 0, 5, 7)], first, many), many),
	).toMatchObject({ isNamed: false });
	expect(takenOf([{ from, to: from }], many)).toBeUndefined();
});

test("of columns with the same name each has its own width", () => {
	const named = (...names: string[]) =>
		keysOf(names.map((name) => ({ name, kind: "text", longest: 1 })));
	const [a, b, c, d] = named("count", "p", "count", "count");
	expect(new Set([a, b, c, d]).size).toBe(4);
	// With another column before them they are still the same.
	expect(named("new", "count", "p", "count").slice(1)).toEqual([a, b, c]);
});

test("rows at their places are as few blocks as it can be", () => {
	expect(rowsAt([], 2)).toEqual([]);
	const spans = rowsAt([7, 3, 4, 12, 5, 4], 2).map((one) => {
		expect(one.of).toBe("rows");
		return [one.from, one.to];
	});
	const at = (at: number) => ({ at, column: 2 });
	expect(spans).toEqual([
		[at(3), at(5)],
		[at(7), at(7)],
		[at(12), at(12)],
	]);
});

test("what is taken is rows, columns or cells by its shape alone", () => {
	const of = (blocks: Block[], extent = many) => takenOf(blocks, extent)?.of;
	const row = { ...cells(3, 4), of: "rows" } as const;
	const column = { ...cells(0, 2), of: "columns" } as const;
	expect(of([row, { ...row, from: { at: 9, column: 0 } }])).toBe("rows");
	// However it was taken: with the keys from one end to the other it is the same.
	expect(of([cells(3, 0, 4, 8)])).toBe("rows");
	expect(of([cells(3, 8, 4, 0)])).toBe("rows");
	expect(of([cells(3, 1, 4, 8)])).toBe("cells");
	expect(of([cells(98, 1, 0, 3)])).toBe("columns");
	expect(of([cells(0, 1, 97, 3)])).toBe("cells");
	// Two halves of a row are not taken as one.
	expect(of([cells(3, 0, 3, 4), cells(3, 5, 3, 8)])).toBe("cells");
	expect(of([column, cells(5, 2)])).toBe("cells");
	expect(of([column, row])).toBe("cells");
	expect(of([{ ...column, of: undefined }])).toBe("cells");
	// One cell of a single column is no row, unless somebody took it as one; and likewise in a single row.
	const thin = { total: 99, columns: 1 };
	expect(of([cells(3, 0)], thin)).toBe("cells");
	expect(of([row], thin)).toBe("rows");
	const flat = { total: 1, columns: 9 };
	expect(of([cells(0, 3)], flat)).toBe("cells");
	expect(of([column], flat)).toBe("columns");
	expect(of([cells(0, 0, 0, 8)], flat)).toBe("rows");
});

test("what is taken out of blocks leaves all the rest of them", () => {
	const extent = { total: 12, columns: 7 };
	const isIn = ({ top, foot, left, right }: Span, at: number, column: number) =>
		at >= top && at <= foot && column >= left && column <= right;
	const places = Array.from({ length: 12 * 7 }, (_, i) => ({
		at: Math.floor(i / 7),
		column: i % 7,
	}));
	const blocks: Block[] = [
		cells(2, 1, 8, 5),
		cells(6, 4, 10, 6),
		{ ...cells(4, 0), of: "rows" },
		{ ...cells(0, 2, 0, 4), of: "columns" },
	];
	for (const hole of [
		cells(4, 3),
		cells(5, 4, 7, 5),
		cells(0, 0),
		cells(11, 6),
		cells(0, 0, 11, 6),
		{ ...cells(6, 0), of: "rows" } as const,
		{ ...cells(0, 4), of: "columns" } as const,
	]) {
		const out = spanOf(hole, extent);
		const left = without(blocks, out, extent).map((one) => spanOf(one, extent));
		for (const { at, column } of places) {
			const was = blocks.some((one) => isIn(spanOf(one, extent), at, column));
			const is = left.some((one) => isIn(one, at, column));
			expect(is, `${JSON.stringify(hole)} ${at} ${column}`).toBe(
				was && !isIn(out, at, column),
			);
		}
	}
	// One of several whole columns leaves whole columns, and a row out of rows leaves rows.
	const columns = { ...cells(0, 2, 0, 5), of: "columns" } as const;
	const one = spanOf({ ...cells(0, 3), of: "columns" }, extent);
	expect(takenOf(without([columns], one, extent), extent)).toMatchObject({
		of: "columns",
		columns: [2, 4, 5],
	});
	const rows = { ...cells(2, 0, 5, 0), of: "rows" } as const;
	const row = spanOf({ ...cells(3, 0), of: "rows" }, extent);
	expect(takenOf(without([rows], row, extent), extent)).toMatchObject({
		of: "rows",
		rows: 3,
	});
	// A cell out of a column leaves cells, which are copied without the name.
	const cell = spanOf(cells(4, 3), extent);
	const rest = without([columns], cell, extent);
	expect(takenOf(rest, extent)?.of).toBe("cells");
	expect(rest.map(({ of }) => of)).toEqual(rest.map(() => undefined));
});

test("a block lies within another one with all of its edges", () => {
	const within = spanOf(cells(2, 2, 5, 5), many);
	expect(isWithin(within, within)).toBe(true);
	expect(isWithin(spanOf(cells(3, 3), many), within)).toBe(true);
	for (const one of [
		cells(1, 2, 5, 5),
		cells(2, 2, 6, 5),
		cells(2, 1, 5, 5),
		cells(2, 2, 5, 6),
	])
		expect(isWithin(spanOf(one, many), within)).toBe(false);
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
	expect(found("", "x")).toEqual([]);
	// Two signs for a millionth, which nobody can tell apart.
	expect(found("10 \u00b5M", "\u03bcm")).toEqual(["10 ", "[\u00b5M]"]);
	expect(found("10 \u03bcM", "\u00b5")).toEqual(["10 ", "[\u03bc]", "M"]);
	// A letter that is two when it is small: no place could be told.
	expect(found("İx", "x")).toEqual(["İx"]);
	expect(pieces("abab", "b").map(({ from }) => from)).toEqual([0, 1, 2, 3]);
});

test("cells are found as the service finds them, which reads the same examples", () => {
	const { found, shown } = JSON.parse(
		readFileSync(
			new URL("../../../tests/fixtures/tables/found.json", import.meta.url),
			"utf8",
		),
	) as {
		shown: [string, string][];
		found: [string, Column["kind"], string, TablePage["decimal"], boolean][];
	};
	expect(shown.length).toBeGreaterThan(10);
	for (const [text, short] of shown) expect(shortened(text)).toBe(short);
	expect(found.length).toBeGreaterThan(40);
	for (const [text, kind, find, decimal, is] of found)
		expect(
			isFound(text, kind, find, decimal),
			`${find} in ${text}, ${kind}, with "${decimal}"`,
		).toBe(is);
});

test("a motif is found in DNA and in RNA", () => {
	const found = (text: string, find: string) =>
		pieces(text, find)
			.filter(({ isFound }) => isFound)
			.map(({ text }) => text);
	expect(found("ggGATTACAgg", "gauuaca")).toEqual(["GATTACA"]);
	expect(found("GGGAUUACAGG", "GATTACA")).toEqual(["GAUUACA"]);
	expect(isFound("GGGAUUACAGG", "text", "GATTACA")).toBe(true);
	expect(nearTo("ACGUACGUACGUGAUUACAGG", "GATTACA", 8, (of) => of.length)).toBe(
		"…ACGUGAUUACAGG",
	);
	// In words they are two letters.
	expect(isFound("unit 2", "text", "tnit")).toBe(false);
	expect(isFound("tRNA", "text", "uRNA")).toBe(false);
	expect(isFound("AUG", "text", "at")).toBe(false);
});

test("a number is found by what is seen of it, or by the digits that somebody has typed", () => {
	const number = "0.8886016071938435";
	for (const find of ["0.888602", "0.88", "8860", "0.8886", "0.889", "8.89e-1"])
		expect(isFound(number, "number", find), find).toBe(true);
	// As it begins in the file, one digit after the other.
	for (const typed of ["50964", "50964.9", "50964.96", "50964.963"])
		for (const sign of ["", "-", "+"])
			expect(isFound(`${sign}50964.963`, "number", typed), typed).toBe(true);
	expect(isFound("-50964.963", "number", "-50964.9")).toBe(true);
	expect(isFound("50964.963", "number", "-50964.9")).toBe(false);
	// By other digits that are not shown it would be found by mistake, and nobody would see why.
	for (const find of ["60160", "8435", "0.887", "888e", "-0.889", "x"])
		expect(isFound(number, "number", find), find).toBe(false);
	expect(isFound("21751.3204", "number", "21751.3")).toBe(true);
	expect(isFound("21751.3204", "number", "21750")).toBe(false);
	expect(isFound("21751.3204", "number", "2.18e4")).toBe(true);
	expect(isFound("1.4675737124985498e-38", "number", "1.47E-38")).toBe(true);
	// Two digits without a point are the beginning of anything.
	expect(isFound("11.6", "number", "12")).toBe(false);
	expect(isFound("1199.7", "number", "1200")).toBe(true);
	expect(isFound("", "number", "0.0")).toBe(false);
	expect(isFound("NA", "number", "na")).toBe(true);
	// In words nothing is rounded.
	expect(isFound("0.88860160", "text", "0.889")).toBe(false);
	expect(isFound("0.88860160", "text", "60160")).toBe(true);
});

test("a number is looked for as a number, as papers write it too", () => {
	for (const typed of [
		"1.5 x 10-6",
		"1.5 × 10−6",
		"1.5×10^-6",
		"1.5·10⁻⁶",
		"1.5*10⁻⁶ ",
		"1.5e−6",
	])
		expect(meant(typed), typed).toBe("1.5e-6");
	expect(meant("−2.3591")).toBe("-2.3591");
	expect(meant("3 × 10⁴")).toBe("3e4");
	expect(meant("3 x 10^4")).toBe("3e4");
	// It can be how large something is, or a word.
	expect(meant("10 x 10")).toBe("10 x 10");
	expect(meant("3 x 104")).toBe("3 x 104");
	expect(meant(" 5–10 nt")).toBe("5–10 nt");
	expect(meant("RNA−7")).toBe("RNA−7");
	// With a comma where the file has one.
	expect(meant("1,5 × 10⁻⁶", ",")).toBe("1,5e-6");
	expect(meant("−2,5", ",")).toBe("-2,5");
	expect(meant("−2.5", ",")).toBe("-2.5");
	expect(meant("1,5 × 10⁻⁶")).toBe("1,5 × 10⁻⁶");
	expect(meant("−2,5")).toBe("−2,5");
});

test("cells are copied as the file has them, and none of them becomes a formula", () => {
	const { text, html } = copyOf(
		["rna_id", "p <adj>"],
		[
			["RNA-001", "0.8886016071938435"],
			["=SUM(A1)", "-4"],
			['two\n=1+1\tand "so"', ""],
		],
	);
	expect(text).toBe(
		'rna_id\tp <adj>\nRNA-001\t0.8886016071938435\n\'=SUM(A1)\t-4\n"two\n\'=1+1\tand ""so"""\t',
	);
	expect(html).toContain("<thead>");
	expect(html).toContain(">p &lt;adj&gt;</th>");
	expect(html).toContain(">'=SUM(A1)</td>");
	// It stays one cell, in a spreadsheet too.
	expect(html).toContain(
		`>two<br style="mso-data-placement:same-cell">'=1+1\tand &quot;so&quot;</td>`,
	);
	expect(html).not.toContain("<adj>");
	const plain = copyOf(undefined, [["a", "b"]]);
	expect(plain.text).toBe("a\tb");
	expect(plain.html).not.toContain("<thead>");
});

test("the words are copied with their spaces and lines, as a spreadsheet writes them between tabs", () => {
	const { text, html, quoted } = copyOf(undefined, [
		["a  b ", "c\td\r\ne", '5" long', '"so"'],
	]);
	expect(text).toBe('a  b \t"c\td\r\ne"\t5" long\t"""so"""');
	expect(html).toContain("white-space:pre-wrap");
	expect(html).toContain(">a  b </td>");
	expect(quoted).toBe(0);
	// One alone is a text and no table.
	const one = copyOf(undefined, [['"c"\td\r\n=e']]);
	expect(one.text).toBe('"c"\td\r\n\'=e');
	expect(one.quoted).toBe(1);
	expect(copyOf(["n"], [["a\nb"]]).text).toBe('n\n"a\nb"');
});

test("a text with lines of its own is shown in one, with a sign where each ends", () => {
	expect(oneLine("one\ntwo\r\nthree\rfour")).toBe("one↵two↵three↵four");
	expect(oneLine("two  spaces\tand a tab")).toBe("two  spaces\tand a tab");
	expect(textOf("one\ntwo", "text")).toBe("one↵two");
});

test("more than a letter can hold is copied as text alone", () => {
	const rows = Array.from({ length: 2001 }, () => Array<string>(100).fill("1"));
	expect(copyOf(undefined, rows).html).toBeUndefined();
	expect(copyOf(undefined, rows).text).toHaveLength(2001 * 200 - 1);
	expect(copyOf(undefined, rows.slice(1)).html).toContain("<td");
});

test("a text that is cut short begins where the word is, and has all the room that there is", () => {
	const text = "ACGUACGUACGUGGGCCC";
	const near = (find: string | undefined, letters: number, of = text) =>
		nearTo(of, find, letters * 7, (text) => text.length * 7);
	expect(near(undefined, 8)).toBe(text);
	expect(near("acg", 8)).toBe(text);
	// Four letters before it, where more of it has no room.
	expect(near("GGG", 8)).toBe("…ACGUGGGCCC");
	// What is behind it is short: then more of what is before it is seen.
	expect(near("GGG", 14)).toBe("…CGUACGUGGGCCC");
	expect(near("CCC", 8)).toBe("…GUGGGCCC".slice(0, 1) + text.slice(-7));
	expect(near("GGG", 18)).toBe(text);
	// With "…" behind it, it is seen only if that has room too.
	expect(near("GGG", 16)).toBe(text);
	expect(near("GGG", 15)).toBe(`…${text.slice(-14)}`);
	expect(near("x", 8)).toBe(text);
	// A name that has room is never cut.
	expect(near("1411", 9, "RNA-11411")).toBe("RNA-11411");
	// Nor where the sign of a cut is wider than what stands behind the word.
	const drawn = (text: string) =>
		[...text].reduce((all, one) => all + (one === "…" ? 14 : 7), 0);
	expect(nearTo("ENSG00000260632", "6063", 15 * 7, drawn)).toBe(
		"ENSG00000260632",
	);
});

test("columns are found by their names, and one without a name is still called something", () => {
	const columns = ["rna_id", "", "Sample_25", "sample_250"].map((name) => ({
		name,
		kind: "text" as const,
		longest: 1,
	}));
	expect(namedSo(columns, "SAMPLE_25")).toEqual([2, 3]);
	expect(namedSo(columns, "x")).toEqual([]);
	const dose: Column[] = [
		{ name: "dose (\u00b5M)", kind: "number", longest: 3 },
	];
	expect(namedSo(dose, "\u03bcm")).toEqual([0]);
	expect(nameOf(columns, 0)).toBe("rna_id");
	expect(nameOf(columns, 1)).toBe("Column 2");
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
function file(
	total: number,
	{ most = PAGE, cuts = [] as number[], isLong = false, isWrong = false } = {},
) {
	const asked: {
		from: number;
		limit: number;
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
		decimal: ".",
		rows_in_file: total,
		total,
		from: isWrong ? from - (from % 500) : from,
		at: null,
		rows: Array.from(
			{ length: Math.max(0, Math.min(limit, most, total - from)) },
			(_, i) => ({
				row: from + i + 1,
				cells: [String(from + i), whole ? "all of it" : "some"],
				...(cuts.includes(from + i) && (!whole || isLong) && { cut: [1] }),
			}),
		),
	});
	const read: ReadTable = ({ from = 0, limit, whole }) =>
		new Promise((done, fails) => {
			asked.push({
				from,
				limit,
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

test("a stretch is read as a whole, with the rows that are here already, and with as few questions as it can be", async () => {
	const { pages, asked } = file(25_000, { most: 10_000 });
	const all = pages.all(150, 24_999, [0]);
	for (let i = 0; i < 3; i++) {
		await settle();
		asked[i].gives();
	}
	expect((await all).map(({ row }) => row)).toEqual(
		Array.from({ length: 24_850 }, (_, i) => i + 151),
	);
	expect(asked.map(({ from, limit }) => [from, limit])).toEqual([
		[200, 10_000],
		[10_200, 10_000],
		[20_200, 4_800],
	]);
	// For what is only looked at they stay small.
	pages.wants(600, 630);
	expect(asked.at(-1)?.limit).toBe(PAGE);
});

test("for a few rows a few are asked for, also where more would have room", async () => {
	const { pages, asked } = file(25_000);
	void pages.one(600);
	void pages.all(700, 740, [0]);
	expect(asked.map(({ from, limit }) => [from, limit])).toEqual([
		[600, 1],
		[700, 41],
	]);
});

test("rows of which a part is here can be had as a whole: those in sight, together, and one question after the other", async () => {
	const { pages, asked } = file(450, { cuts: [3, 4, 5, 9, 20] });
	const questions = () =>
		asked.map(({ from, limit, whole }) => [from, limit, whole]);
	pages.wantsWhole([3, 4, 5, 9]);
	pages.wantsWhole([3, 4, 5, 9]);
	expect(questions()).toEqual([[3, 3, true]]);
	// Somebody has gone on: what is out of sight by now is not asked for.
	pages.wantsWhole([20]);
	expect(asked).toHaveLength(1);
	const before = pages.version();
	asked[0].gives();
	await settle();
	expect(pages.rowAt(3)).toEqual({ row: 4, cells: ["3", "all of it"] });
	expect(pages.rowAt(5)).toEqual({ row: 6, cells: ["5", "all of it"] });
	expect(pages.version()).toBe(before + 1);
	expect(questions()).toEqual([
		[3, 3, true],
		[20, 1, true],
	]);
	// What has come is not asked for again.
	pages.wantsWhole([3, 4, 5]);
	expect(asked).toHaveLength(2);
	// Where that fails the part stays, nothing is said, and it is not tried again and again.
	asked[1].fails();
	await settle();
	expect(pages.rowAt(20)?.cells[1]).toBe("some");
	expect(pages.failure).toBeUndefined();
	pages.wantsWhole([20]);
	expect(asked).toHaveLength(2);
});

test("a row that is still cut when all of it was asked for is not asked for again", async () => {
	const { pages, asked } = file(450, { cuts: [3, 4], isLong: true });
	pages.wantsWhole([3, 4]);
	asked[0].gives();
	await settle();
	expect(asked.map(({ from }) => from)).toEqual([3, 4]);
	asked[1].gives();
	await settle();
	pages.wantsWhole([3, 4]);
	expect(asked).toHaveLength(2);
});

test("a row that went and came again can be had as a whole again", async () => {
	const { pages, asked } = file(100_000, { cuts: [3] });
	pages.wantsWhole([3]);
	asked[0].gives();
	await settle();
	expect(pages.rowAt(3)?.cut).toBeUndefined();
	for (let at = 200; at < 11_000; at += 200) {
		pages.wants(at, at + 20);
		asked.at(-1)?.gives();
		await settle();
	}
	expect(pages.rowAt(3)).toBeUndefined();
	pages.wants(0, 20);
	asked.at(-1)?.gives();
	await settle();
	expect(pages.rowAt(3)?.cut).toEqual([1]);
	pages.wantsWhole([3]);
	expect(asked.at(-1)).toMatchObject({ from: 3, whole: true });
});

test("an answer without rows, or with others than were asked for, is a failure and is not asked for again and again", async () => {
	const none = file(5000, { most: 0 });
	none.pages.wants(600, 630);
	none.asked[0].gives();
	await settle();
	expect(none.pages.failure).toBe("These rows could not be read.");
	expect(none.asked).toHaveLength(1);
	const other = file(5000, { isWrong: true });
	const rows = other.pages.all(600, 603, [0]);
	other.asked[0].gives();
	await expect(rows).rejects.toThrow("These rows could not be read.");
});

test("whoever has gone on is not stopped by rows that were only passed by", async () => {
	const { pages, asked, froms } = file(5000);
	pages.wants(600, 630);
	pages.wants(1000, 1030);
	pages.wants(2000, 2030);
	asked[0].fails();
	await settle();
	expect(pages.failure).toBeUndefined();
	expect(froms()).toEqual([600, 1000, 2000]);
});

test("a cell that was given only in part is read as a whole before it is copied, and only where it is wanted", async () => {
	const { pages, asked } = file(450, { cuts: [3] });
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
	const other = file(450, { cuts: [3], isLong: true });
	const fails = other.pages.all(0, 5, [0, 1]);
	await settle();
	other.asked[0].gives();
	await expect(fails).rejects.toThrow("A cell in it is too long.");
});

test("rows of another version of the file are never mixed with these", async () => {
	const { pages, asked, others } = file(5000);
	pages.wants(590, 630);
	asked[0].gives(2);
	asked[1].gives(2);
	await settle();
	// It is told once.
	expect(others()).toBe(1);
	expect(pages.rowAt(600)).toBeUndefined();
});
