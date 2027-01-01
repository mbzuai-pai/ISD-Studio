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
	/** One for each column. */
	cells: readonly string[];
	/** The columns in which the cell is longer than what is given of it. */
	cut?: readonly number[];
};
/** What the service answers (`GET …/table`): some rows of a file, in the order and with the word that were asked for. Places among them, as `from`, `at` and `places`, count from 0. */
export type TablePage = {
	ref: { uri: string };
	/** "gone": the version that was asked for is no longer there, and this is the file as it is now. */
	state: string;
	notes: readonly string[];
	columns: readonly Column[];
	/** The sign that parts a number's digits. Where it is a comma, some can still have a point. */
	decimal: "." | ",";
	rows_in_file: number;
	/** Those that are left by `find`. */
	total: number;
	/** As it was asked for; with `row` the beginning of its page. */
	from: number;
	/** Where the row stands that was asked for, or null. */
	at: number | null;
	/** Where the `places` stand that were asked for, or null for one that is not among these rows. */
	places?: readonly (number | null)[] | null;
	/** From there on, without a gap. They can be fewer than were asked for, and are never none as long as there are rows. */
	rows: readonly TableRow[];
};
/** `find` has up to 200 letters. */
export type Query = { sort?: number; down?: boolean; find?: string };
/** Asks Studio for rows. It rejects with an error whose message is a sentence for a person. */
export type ReadTable = (
	asked: {
		from?: number;
		/** In place of `from`: the page in which this row of the file stands. */
		row?: number;
		/** Rows of the file, by their numbers, whose places are wanted too. */
		places?: readonly number[];
		limit: number;
		/** Cells as long as they are. */
		whole?: boolean;
	} & Query,
) => Promise<TablePage>;

export const count = (n: number, one: string) =>
	`${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
export const rowsText = (n: number) => count(n, "row");
export const columnsText = (n: number) => count(n, "column");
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
/** Small letters. The sign for a millionth and the Greek letter look the same, and keyboards have one or the other. */
const small = (text: string) =>
	text.toLowerCase().replaceAll("\u00b5", "\u03bc");
/** The columns with the word in their names. */
export const namedSo = (columns: readonly Column[], find: string) =>
	columns.flatMap(({ name }, column) =>
		small(name).includes(small(find)) ? [column] : [],
	);

/** A motif: then T and U are the same, as somebody types it who has the gene in mind. */
const MOTIF = /^[acgtun]{3,}$/i;
/** As it is compared, letter for letter. */
const plain = (text: string, find: string) =>
	MOTIF.test(find) ? small(text).replaceAll("t", "u") : small(text);

const RAISED = "⁰¹²³⁴⁵⁶⁷⁸⁹";
/** What somebody typed, as it is looked for: with a power of ten and a minus as a paper sets them it is still a number. */
export function meant(words: string, decimal: TablePage["decimal"] = ".") {
	const text = words.trim();
	const isRaised = /[⁺⁻⁰¹²³⁴-⁹]/.test(text);
	const plainer = text
		.replace(/[⁰¹²³⁴-⁹]/g, (one) => String(RAISED.indexOf(one)))
		.replace(/⁺/g, "+")
		.replace(/[⁻−–]/g, "-");
	const [, value, sign, power] =
		/^([-+]?\d+(?:[.,]\d+)?)\s*[x×·*]\s*10\s*(\^?\s*[-+]?)(\d+)$/i.exec(
			plainer,
		) ?? [];
	// "10 x 10" can be how large something is.
	if (value && (isRaised || sign) && (decimal === "," || !value.includes(",")))
		return `${value}e${sign.includes("-") ? "-" : ""}${power}`;
	return NUMBER.test(pointed(plainer, decimal)) ? plainer : text;
}

/** With a point, whichever sign the file has. */
const pointed = (text: string, decimal: TablePage["decimal"]) =>
	decimal === "," ? text.replace(",", ".") : text;
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;
/** Whether the number of a cell, rounded to as many digits as somebody typed, is what they typed. */
function isRounded(text: string, find: string) {
	if (!NUMBER.test(text.trim()) || !NUMBER.test(find)) return false;
	const digits = find
		.replace(/e.*$/i, "")
		.replace(/[-+.]/g, "")
		.replace(/^0+/, "").length;
	// "12" can be the beginning of anything.
	if (digits === 0 || digits > 100 || (digits < 3 && !/[.e]/i.test(find)))
		return false;
	return Number(Number(text).toPrecision(digits)) === Number(find);
}
/**
 * Whether a cell has the word in it. A number has it where that is seen, and where it begins with it in the file: by other digits that are
 * not shown it would be found by mistake. The service finds rows by the same rules.
 */
export const isFound = (
	text: string,
	kind: Column["kind"],
	find: string,
	decimal: TablePage["decimal"] = ".",
) =>
	kind === "number"
		? small(shortened(text)).includes(small(find)) ||
			[text, text.replace(/^[-+]/, "")].some((one) =>
				small(one).startsWith(small(find)),
			) ||
			isRounded(pointed(text, decimal), pointed(find, decimal))
		: plain(text, find).includes(plain(find, find));

/** A text in one line, where a line of its own ends it has a sign for that. */
export const oneLine = (text: string) =>
	text.replace(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/g, "↵");

/** So much a letter takes at least, in pixels. */
const LEAST = 3;
/** A text in so much room: from a little before what was looked for, where that would not be seen, and with as much of it as there is room for. */
export function nearTo(
	text: string,
	find: string | undefined,
	room: number,
	widthOf: (text: string) => number,
) {
	const at = find ? plain(text, find).indexOf(plain(find, find)) : -1;
	if (!find || at < 1) return text;
	if (text.length * LEAST < room && widthOf(text) <= room) return text;
	const end = at + find.length;
	const isSeen =
		end * LEAST < room &&
		widthOf(text.slice(0, end)) + (end < text.length ? widthOf("…") : 0) <=
			room;
	if (isSeen) return text;
	// The last letters that have room together.
	let from = text.length;
	let left = room - widthOf("…");
	while (from > 0) {
		left -= widthOf(text[from - 1]);
		if (left < 0) break;
		from--;
	}
	from = Math.max(Math.min(at - 4, from), 0);
	return from > 0 ? `…${text.slice(from)}` : text;
}

/** What is shown, in pieces: what was looked for, and what lies between. */
export function pieces(shown: string, find: string) {
	const [all, word] = [plain(shown, find), plain(find, find)];
	// A letter that is two when it is small: no place could be told.
	if (all.length !== shown.length)
		return [{ from: 0, text: shown, isFound: false }];
	const found: { from: number; text: string; isFound: boolean }[] = [];
	let from = 0;
	while (from < shown.length) {
		const at = word ? all.indexOf(word, from) : -1;
		const until = at < 0 ? shown.length : at;
		if (until > from)
			found.push({ from, text: shown.slice(from, until), isFound: false });
		if (at < 0) break;
		from = at + word.length;
		found.push({ from: at, text: shown.slice(at, from), isFound: true });
	}
	return found;
}

const escaped = (text: string) =>
	text.replace(
		/[&<>"]/g,
		(one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[one] ?? "&quot;",
	);
/** A table with more cells than this is copied without the form of one: it would be a hundred times as large. */
export const FORMED = 200_000;
/** What a spreadsheet would work out is text there too, in each line of a cell. */
const safe = (cell: string) => cell.replace(/[^\r\n]+/g, noFormula);
/** As a spreadsheet writes a cell between tabs: in quotes where it would be taken for several, or for one in quotes. */
const between = (cell: string) =>
	/[\t\r\n]|^"/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
/** For a spreadsheet, and as a table for a letter. */
export function copyOf(
	names: readonly string[] | undefined,
	rows: readonly (readonly string[])[],
): { text: string; html?: string; quoted: number } {
	const all = [...(names ? [names] : []), ...rows];
	/** So many cells got a sign that they do not have in the file. */
	const quoted = all.reduce(
		(sum, cells) => sum + cells.filter((cell) => safe(cell) !== cell).length,
		0,
	);
	// One cell alone is a text, and no table.
	const isOne = all.length === 1 && all[0].length === 1;
	const line = (cells: readonly string[]) =>
		isOne
			? safe(cells[0])
			: cells.map((cell) => between(safe(cell))).join("\t");
	// A spreadsheet takes a line of its own for another cell, unless it is told.
	const lines = (cell: string) =>
		escaped(safe(cell)).replace(
			/\r\n|[\r\n]/g,
			'<br style="mso-data-placement:same-cell">',
		);
	const row = (tag: "th" | "td", cells: readonly string[]) =>
		`<tr>${cells.map((cell) => `<${tag} style="padding:2px 12px 2px 0;text-align:left">${lines(cell)}</${tag}>`).join("")}</tr>`;
	const text = all.map(line).join("\n");
	if (rows.length * (rows[0]?.length ?? 0) > FORMED) return { text, quoted };
	return {
		text,
		quoted,
		html: `<table style="border-collapse:collapse;white-space:pre-wrap">${names ? `<thead>${row("th", names)}</thead>` : ""}<tbody>${rows.map((one) => row("td", one)).join("")}</tbody></table>`,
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
