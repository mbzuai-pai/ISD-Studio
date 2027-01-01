// How wide the columns of a table are: as the words in them need, measured in the page itself, since a canvas knows neither the digits
// of a column nor what stands between the letters.
import { cn } from "@/lib/utils";
import {
	type Column,
	isSequence,
	nameOf,
	oneLine,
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
	kind === "number" ? shortened(text) : oneLine(text);

/** Names are heavier than what stands in a cell. */
type Words = { text: string; isCode?: boolean; isCell?: boolean };
function widthsIn(grid: Element, all: readonly Words[]) {
	const at = document.createElement("div");
	at.className =
		"invisible absolute top-0 left-0 size-0 overflow-clip whitespace-pre font-medium tabular-nums";
	for (const { text, isCode, isCell } of all) {
		const one = document.createElement("span");
		one.className = cn(
			"absolute",
			isCode && "font-mono",
			(isCode || isCell) && "font-normal",
		);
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

/** What a text takes in a cell, in pixels, letter by letter: each digit is as wide as the next. */
export type WidthOf = (text: string, isCode?: boolean) => number;
const LETTERS = [
	...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)),
	..."…↵−µ∆αβ",
];
/** One that was not measured is as wide as it is high. */
const OTHER = 14;
function lettersIn(grid: Element): WidthOf {
	const [code, ...each] = widthsIn(grid, [
		// Ten of them: one alone would be rounded.
		{ text: "A".repeat(10), isCode: true },
		...LETTERS.map((letter) => ({ text: letter.repeat(10), isCell: true })),
	]);
	const of = new Map(LETTERS.map((letter, i) => [letter, each[i] / 10]));
	return (text, isCode) => {
		if (isCode) return (text.length * code) / 10;
		let all = 0;
		for (const letter of text) all += of.get(letter) ?? OTHER;
		return all;
	};
}

export type Fit = {
	widths: readonly number[];
	/** The columns in which each cell is a sequence. */
	codes: ReadonlySet<number>;
	widthOf: WidthOf;
};
/** What a column is known by while the file changes: its name, and which one of that name it is. */
export function keysOf(columns: readonly Column[]) {
	const seen = new Map<string, number>();
	return columns.map(({ name }) => {
		const nth = seen.get(name) ?? 0;
		seen.set(name, nth + 1);
		return `${nth} ${name}`;
	});
}

/** As wide as the words need, as far as they are known, and as somebody has made them, by their keys. */
export function fitted(
	grid: Element,
	page: TablePage,
	own: ReadonlyMap<string, number>,
): Fit {
	const { columns, rows } = page;
	const keys = keysOf(columns);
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
		columns.map((_, column) => ({ text: oneLine(nameOf(columns, column)) })),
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
		(width, column) => own.get(keys[column]) ?? Math.min(width, WIDEST),
	);
	// Long texts have the room that nothing else needs.
	const free =
		grid.clientWidth -
		numbersOf(page) -
		BAR -
		widths.reduce((all, one) => all + one, 0);
	const cut = needed.flatMap((width, column) =>
		width > WIDEST && !own.has(keys[column]) ? [column] : [],
	);
	for (const column of cut)
		if (free > 0)
			widths[column] = Math.min(
				needed[column],
				WIDEST + Math.floor(free / cut.length),
			);
	return { widths, codes, widthOf: lettersIn(grid) };
}

/** As wide as a column needs, with its name: by the cells that are here, and by how long the longest one in the file is. */
export function fits(
	grid: Element,
	{ name, kind, longest }: Column,
	cells: readonly string[],
	isCode: boolean,
) {
	const most = longestOf(cells.map((text) => textOf(text, kind)));
	const [words, of] = widthsIn(grid, [
		{ text: most, isCode },
		{ text: oneLine(name) },
	]);
	const more = kind === "text" ? longest / Math.max(most.length, 1) : 1;
	return Math.ceil(Math.max(words * Math.max(more, 1), of + SIGN) + 2 * BESIDE);
}
