// What the table viewer works with: the rows that the service gives, and a block of cells in them. Pure, so that it can be tried
// without a page.
import { noFormula } from "@/design-system/markdownCopy";

export type Column = {
	name: string;
	kind: "number" | "text";
	/** The characters of its longest cell, in the whole file. */
	longest: number;
};
export type TableRow = {
	/** The data row in the file, from 1 on, whatever the order that is shown: references are made of it. */
	row: number;
	cells: readonly string[];
	/** The columns in which the cell is longer than what is given of it. */
	cut?: readonly number[];
};
/** What the service answers (`GET …/table`): some rows of a file, in the order and with the word that were asked for. */
export type TablePage = {
	ref: { uri: string };
	/** "gone": the version that was asked for is no longer there, and this is the file as it is now. */
	state: string;
	notes: readonly string[];
	columns: readonly Column[];
	rows_in_file: number;
	/** Those that are left by `find`. */
	total: number;
	from: number;
	/** Where the row stands that was asked for, or null. */
	at: number | null;
	rows: readonly TableRow[];
};
export type Query = { sort?: number; down?: boolean; find?: string };
/** Asks Studio for rows. It rejects with an error whose message is a sentence for a person. */
export type ReadTable = (
	asked: {
		from?: number;
		/** In place of `from`: the page in which this row of the file stands. */
		row?: number;
		limit: number;
		/** Cells as long as they are. */
		whole?: boolean;
	} & Query,
) => Promise<TablePage>;

/** A cell, by its place in the order that is shown. -1 is the line of names. */
export type Place = { at: number; column: number };
/** From the cell where it was begun to the one where it ends, and all between; or whole rows, or whole columns. */
export type Block = { from: Place; to: Place; of?: "rows" | "columns" };
export type Span = { top: number; foot: number; left: number; right: number };

export const spanOf = (
	{ from, to, of }: Block,
	total: number,
	columns: number,
): Span => ({
	top: of === "columns" ? 0 : Math.min(from.at, to.at),
	foot: of === "columns" ? total - 1 : Math.max(from.at, to.at),
	left: of === "rows" ? 0 : Math.min(from.column, to.column),
	right: of === "rows" ? columns - 1 : Math.max(from.column, to.column),
});

/** Some rows that lie together, and the columns that are taken in each of them. */
export type Part = { top: number; foot: number; columns: readonly number[] };
/** All that was taken, each cell once: from the top down, and the columns from the left. */
export type Taken = {
	parts: readonly Part[];
	columns: readonly number[];
	rows: number;
	cells: number;
	/** Of what it is made: that is how it is counted, and rows and columns are copied with the names. */
	of: "rows" | "columns" | "cells";
};
export function takenOf(
	blocks: readonly Block[],
	total: number,
	columns: number,
): Taken | undefined {
	const spans = blocks.map((block) => spanOf(block, total, columns));
	if (spans.length === 0) return undefined;
	const cuts = [...new Set(spans.flatMap(({ top, foot }) => [top, foot + 1]))];
	cuts.sort((a, b) => a - b);
	const among = (spans: readonly Span[]) =>
		Array.from({ length: columns }, (_, column) => column).filter((column) =>
			spans.some(({ left, right }) => column >= left && column <= right),
		);
	const parts = cuts
		.slice(0, -1)
		.map((top, i) => ({
			top,
			foot: cuts[i + 1] - 1,
			columns: among(
				spans.filter((one) => one.top <= top && one.foot >= cuts[i + 1] - 1),
			),
		}))
		.filter(({ columns }) => columns.length > 0);
	const rows = parts.reduce((all, { top, foot }) => all + foot - top + 1, 0);
	// Of a table with one column each cell is a row: then it is a cell that somebody has taken.
	const isRows = ({ of }: Block, i: number) =>
		of === "rows" ||
		(columns > 1 && spans[i].left === 0 && spans[i].right === columns - 1);
	return {
		parts,
		columns: among(spans),
		rows,
		cells: parts.reduce(
			(all, { top, foot, columns }) => all + (foot - top + 1) * columns.length,
			0,
		),
		of: blocks.every(isRows)
			? "rows"
			: blocks.every(({ of }) => of === "columns")
				? "columns"
				: "cells",
	};
}
export const isIn = (
	{ top, foot, left, right }: Span,
	at: number,
	column: number,
) => at >= top && at <= foot && column >= left && column <= right;

const count = (n: number, one: string) =>
	`${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
export const rowsText = (n: number) => count(n, "row");
export const columnsText = (n: number) => count(n, "column");
/** "3 rows", "2 columns", "24 cells". */
export const sizeText = ({ of, rows, columns, cells }: Taken) =>
	of === "rows"
		? rowsText(rows)
		: of === "columns"
			? columnsText(columns.length)
			: count(cells, "cell");

/** So many digits of a number are shown. A script writes sixteen, and nobody reads a column of those. */
const DIGITS = 6;
const DIGITS_AT_MOST = 15;
/** From here on down a number has its zeros in an exponent. */
const SMALL = 1e-4;
/** A number as it is shown in a cell. What is copied is always the one of the file. */
export function shortened(text: string) {
	const [, whole, part] = /^[-+]?(\d*)\.(\d+)(?:e[-+]?\d+)?$/i.exec(text) ?? [];
	// Without a point it can be the number of something, and not a measure.
	if (part === undefined) return text;
	const digits = `${whole}${part}`.replace(/^0+/, "").length;
	if (digits <= DIGITS) return text;
	const value = Number(text);
	// Beyond what a number can be here it would be shown as another one.
	if (value === 0 || !Number.isFinite(value) || whole.length > DIGITS_AT_MOST)
		return text;
	// What stands before the point is never rounded.
	const kept = Math.max(DIGITS, whole.replace(/^0+/, "").length + 1);
	return Math.abs(value) < SMALL
		? value.toExponential(DIGITS - 1)
		: value.toPrecision(kept);
}

/** What comes next of the order with a press on a name: up, down, and as in the file. */
export const turned = ({ sort, down, find }: Query, column: number): Query =>
	sort !== column
		? { sort: column, find }
		: down
			? { find }
			: { sort: column, down: true, find };

/** What a column is called where it has to be said. In the line of names one without a name has none, as in the file. */
export const nameOf = (columns: readonly Column[], column: number) =>
	columns[column].name || `Column ${column + 1}`;
/** The columns with the word in their names. */
export const namedSo = (columns: readonly Column[], find: string) =>
	columns.flatMap(({ name }, column) =>
		name.toLowerCase().includes(find.toLowerCase()) ? [column] : [],
	);

/** A text of which only so many letters have room: from a little before what was looked for, where that would not be seen. */
export function nearTo(text: string, find: string | undefined, room: number) {
	const at = find ? text.toLowerCase().indexOf(find.toLowerCase()) : -1;
	const from = at - 4;
	return from > 0 && at + (find?.length ?? 0) > room - 1
		? `…${text.slice(from)}`
		: text;
}

/** The pieces of a cell that are what was looked for, and those between. */
export function pieces(text: string, find: string | undefined) {
	const [all, one] = [text.toLowerCase(), find?.toLowerCase() ?? ""];
	// Of some letters the small one is longer: then the places would not be the same.
	if (!one || all.length !== text.length)
		return [{ from: 0, text, isFound: false }];
	const found = [];
	let at = 0;
	for (let next = all.indexOf(one); next >= 0; next = all.indexOf(one, at)) {
		if (next > at)
			found.push({ from: at, text: text.slice(at, next), isFound: false });
		at = next + one.length;
		found.push({ from: next, text: text.slice(next, at), isFound: true });
	}
	if (at < text.length || found.length === 0)
		found.push({ from: at, text: text.slice(at), isFound: false });
	return found;
}

/** The same for a cell that shows less than stands in the file: all of it is found where it shows nothing of what was looked for. */
export function foundIn(shown: string, whole: string, find: string) {
	const found = pieces(shown, find);
	const isThere = found.some(({ isFound }) => isFound);
	return !isThere && whole.toLowerCase().includes(find.toLowerCase())
		? [{ from: 0, text: shown, isFound: true }]
		: found;
}

const escaped = (text: string) =>
	text.replace(
		/[&<>"]/g,
		(one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[one] ?? "&quot;",
	);
/** A table with more cells than this is copied without the form of one: it would be a hundred times as large. */
export const FORMED = 200_000;
/** For a spreadsheet, and as a table for a letter. What a spreadsheet would work out is text there too. */
export function copyOf(
	names: readonly string[] | undefined,
	rows: readonly (readonly string[])[],
): { text: string; html?: string } {
	const line = (cells: readonly string[]) =>
		cells.map((cell) => noFormula(cell.replace(/[\t\r\n]+/g, " "))).join("\t");
	const row = (tag: "th" | "td", cells: readonly string[]) =>
		`<tr>${cells.map((cell) => `<${tag} style="padding:2px 12px 2px 0;text-align:left">${escaped(noFormula(cell))}</${tag}>`).join("")}</tr>`;
	const text = [...(names ? [names] : []), ...rows].map(line).join("\n");
	if (rows.length * (rows[0]?.length ?? 0) > FORMED) return { text };
	return {
		text,
		html: `<table style="border-collapse:collapse">${names ? `<thead>${row("th", names)}</thead>` : ""}<tbody>${rows.map((one) => row("td", one)).join("")}</tbody></table>`,
	};
}

/** The last one that begins at or before this, where `begins` goes up. */
export function lastBefore(begins: readonly number[], at: number) {
	let [low, high] = [0, begins.length - 1];
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (begins[middle] <= at) low = middle;
		else high = middle - 1;
	}
	return low;
}

/** A strand as letters, or its pairs as brackets: to be read letter by letter, in letters of one width. */
const LETTERS = /^(?:[ACGTUN]{8,}|[().[\]{}<>]{8,})$/i;
export const isSequence = (cells: readonly string[]) =>
	cells.some(Boolean) && cells.every((cell) => !cell || LETTERS.test(cell));
