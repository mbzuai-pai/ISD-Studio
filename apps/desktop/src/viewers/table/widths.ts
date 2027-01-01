// How wide the columns of a table are: as the words in them need, measured in the page itself, since a canvas knows neither the digits
// of a column nor what stands between the letters.
import {
	type Column,
	isSequence,
	nameOf,
	shortened,
	type TablePage,
} from "./table";

/** On each side of the words in a cell, in pixels. */
export const BESIDE = 10;
export const NARROWEST = 48;
const WIDEST = 280;
/** What the bar at the side takes: its room is kept, so that nothing moves when it comes. */
export const BAR = 14;
/** What the numbers of the rows take. */
export const numbersOf = ({ rows_in_file }: TablePage) =>
	2 * BESIDE + 8 * String(rows_in_file).length;
/** The sign of the order, with its room. */
const SIGN = 18;

export const clamp = (value: number, least: number, most: number) =>
	Math.max(Math.min(value, most), least);

/** What a cell shows of what stands in the file. */
export const textOf = (text: string, kind: Column["kind"]) =>
	kind === "number" ? shortened(text) : text;

type Words = { text: string; isCode?: boolean };
function widthsIn(grid: Element, all: readonly Words[]) {
	const at = document.createElement("div");
	at.className =
		"invisible absolute top-0 left-0 size-0 overflow-clip whitespace-pre font-medium tabular-nums";
	for (const { text, isCode } of all) {
		const one = document.createElement("span");
		one.className = isCode ? "absolute font-mono font-normal" : "absolute";
		one.textContent = text;
		at.append(one);
	}
	grid.append(at);
	const widths = Array.from(
		at.children,
		(one) => one.getBoundingClientRect().width,
	);
	at.remove();
	return widths;
}

/** Of texts in one column, the widest as far as their letters tell: digits and capitals are wider than the others. */
function longestOf(texts: readonly string[]) {
	const wide = (text: string) =>
		text.length + (text.match(/[\dA-Z]/g)?.length ?? 0) / 2;
	return texts.reduce((most, one) => (wide(one) > wide(most) ? one : most), "");
}

/** What a number takes, in pixels: each digit is as wide as the next. */
export type WidthOf = (number: string) => number;
const LETTERS = "0123456789.,-+eEInfinityNaN %";
export function numbersIn(grid: Element): WidthOf {
	const letters = [...new Set(LETTERS)];
	const each = widthsIn(
		grid,
		// Ten of them: one alone would be rounded.
		letters.map((letter) => ({ text: letter.repeat(10) })),
	);
	const of = new Map(letters.map((letter, i) => [letter, each[i] / 10]));
	const other = of.get("0") ?? 8;
	return (number) =>
		[...number].reduce((all, one) => all + (of.get(one) ?? other), 0);
}

export type Fit = {
	widths: readonly number[];
	/** The columns in which each cell is a sequence. */
	codes: ReadonlySet<number>;
	widthOf: WidthOf;
};
/** As wide as the words need, as far as they are known, and as somebody has made them, by their names. */
export function fitted(
	grid: Element,
	page: TablePage,
	own: ReadonlyMap<string, number>,
): Fit {
	const { columns, rows } = page;
	const cells = columns.map((_, column) =>
		rows.map(({ cells }) => cells[column] ?? ""),
	);
	const codes = new Set(
		columns.flatMap(({ kind }, column) =>
			kind === "text" && isSequence(cells[column]) ? [column] : [],
		),
	);
	const shown = columns.map(({ kind }, column) =>
		longestOf(cells[column].map((text) => textOf(text, kind))),
	);
	const names = widthsIn(
		grid,
		columns.map((_, column) => ({ text: nameOf(columns, column) })),
	);
	const words = widthsIn(
		grid,
		shown.map((text, column) => ({ text, isCode: codes.has(column) })),
	);
	const needed = words.map((width, column) => {
		const { kind, longest } = columns[column];
		// Rows that are not here yet can have longer cells. Of a number no more is shown than of these.
		const more =
			kind === "text" ? longest / Math.max(shown[column].length, 1) : 1;
		const wide = Math.max(names[column] + SIGN, width * Math.max(more, 1));
		return Math.ceil(Math.max(wide + 2 * BESIDE, NARROWEST));
	});
	const widths = needed.map(
		(width, column) => own.get(columns[column].name) ?? Math.min(width, WIDEST),
	);
	// Long texts have the room that nothing else needs.
	const free =
		grid.clientWidth -
		numbersOf(page) -
		BAR -
		widths.reduce((all, one) => all + one, 0);
	const cut = needed.flatMap((width, column) =>
		width > WIDEST && !own.has(columns[column].name) ? [column] : [],
	);
	for (const column of cut)
		if (free > 0)
			widths[column] = Math.min(
				needed[column],
				WIDEST + Math.floor(free / cut.length),
			);
	return { widths, codes, widthOf: numbersIn(grid) };
}

/** As wide as these cells of one column need, with its name. */
export function fits(
	grid: Element,
	name: string,
	texts: readonly string[],
	isCode: boolean,
) {
	const [words, of] = widthsIn(grid, [
		{ text: longestOf(texts), isCode },
		{ text: name },
	]);
	return Math.ceil(Math.max(words, of + SIGN) + 2 * BESIDE);
}
