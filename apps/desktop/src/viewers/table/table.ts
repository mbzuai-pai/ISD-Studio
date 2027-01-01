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
	rows: readonly TableRow[];
};
export type Query = { sort?: number; down?: boolean; find?: string };
/** Asks Studio for rows. It rejects with an error whose message is a sentence for a person. */
export type ReadTable = (
	asked: { from: number; limit: number } & Query,
) => Promise<TablePage>;

/** A cell, by its place in the order that is shown. -1 is the line of names. */
export type Place = { at: number; column: number };
/** From the cell where it was begun to the one where it ends, and all between. */
export type Block = { from: Place; to: Place; isRows?: boolean };

export const spanOf = ({ from, to, isRows }: Block, columns: number) => ({
	top: Math.min(from.at, to.at),
	foot: Math.max(from.at, to.at),
	left: isRows ? 0 : Math.min(from.column, to.column),
	right: isRows ? columns - 1 : Math.max(from.column, to.column),
});
export type Span = ReturnType<typeof spanOf>;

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

const count = (n: number, one: string) =>
	`${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
export const rowsText = (n: number) => count(n, "row");
/** "3 rows", "24 cells". */
export function sizeText({ isRows }: Block, { top, foot, left, right }: Span) {
	const rows = foot - top + 1;
	return isRows ? rowsText(rows) : count(rows * (right - left + 1), "cell");
}

/** What comes next of the order with a press on a name: up, down, and as in the file. */
export const turned = ({ sort, down, find }: Query, column: number): Query =>
	sort !== column
		? { sort: column, find }
		: down
			? { find }
			: { sort: column, down: true, find };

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
/** For a spreadsheet, and as a table for a letter. What a spreadsheet would work out is text there too. */
export function copyOf(
	names: readonly string[] | undefined,
	rows: readonly (readonly string[])[],
) {
	const line = (cells: readonly string[]) =>
		cells.map((cell) => noFormula(cell.replace(/\s+/g, " ").trim())).join("\t");
	const row = (tag: "th" | "td", cells: readonly string[]) =>
		`<tr>${cells.map((cell) => `<${tag} style="padding:2px 12px 2px 0;text-align:left">${escaped(noFormula(cell))}</${tag}>`).join("")}</tr>`;
	return {
		text: [...(names ? [names] : []), ...rows].map(line).join("\n"),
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
