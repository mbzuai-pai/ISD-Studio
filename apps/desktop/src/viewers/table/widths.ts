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
	oneLine(kind === "number" ? shortened(text) : text);

/** As the words are drawn: where Studio's font has no such letters the system can have another one for each weight. */
const DRAWN = {
	name: "font-medium",
	text: "font-normal",
	number: "font-normal tabular-nums",
	code: "font-mono font-normal",
};
type Words = { text: string; as: keyof typeof DRAWN };
function widthsIn(grid: Element, all: readonly Words[]) {
	const at = document.createElement("div");
	at.className =
		"invisible absolute top-0 left-0 size-0 overflow-clip whitespace-pre";
	for (const { text, as } of all) {
		const one = document.createElement("span");
		one.className = cn("absolute", DRAWN[as]);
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
		{ text: "A".repeat(10), as: "code" },
		...LETTERS.map((letter) => ({
			text: letter.repeat(10),
			as: "number" as const,
		})),
	]);
	const of = new Map(LETTERS.map((letter, i) => [letter, each[i] / 10]));
	return (text, isCode) => {
		if (isCode) return (text.length * code) / 10;
		let all = 0;
		for (const letter of text) all += of.get(letter) ?? OTHER;
		return all;
	};
}

/** Of the texts in one column the widest, and what it takes: no less than a cell reckons with, or it would have no room for it. */
function widestOf(
	texts: readonly string[],
	widthOf: WidthOf,
	isCode: boolean,
): { text: string; width: number; letters: number } {
	let widest = { text: "", width: 0 };
	/** So many has the longest one, which can be another. */
	let letters = 1;
	for (const text of texts) {
		const width = widthOf(text, isCode);
		if (width > widest.width) widest = { text, width };
		letters = Math.max(letters, text.length);
	}
	return { ...widest, letters };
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
	const widthOf = lettersIn(grid);
	const shown = columns.map(({ kind }, column) =>
		widestOf(
			cells[column].map((text) => textOf(text, kind)),
			widthOf,
			codes.has(column),
		),
	);
	const names = widthsIn(
		grid,
		columns.map((_, column) => ({
			text: oneLine(nameOf(columns, column)),
			as: "name",
		})),
	);
	const words = widthsIn(
		grid,
		shown.map(({ text }, column) => ({
			text,
			as: codes.has(column) ? "code" : columns[column].kind,
		})),
	);
	const needed = shown.map(({ width: own, letters }, column) => {
		const { kind, longest } = columns[column];
		// Only a number has to have the room that its cell reckons with: a text is shown as far as it goes.
		const width =
			kind === "text" ? words[column] : Math.max(own, words[column]);
		// Rows that are not here yet can have longer cells. Of a number no more is shown than of these.
		const more = kind === "text" ? longest / letters : 1;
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
	return { widths, codes, widthOf };
}

/** As wide as a column needs, with its name: by the cells that are here, and by how long the longest one in the file is. */
export function fits(
	grid: Element,
	{ name, kind, longest }: Column,
	cells: readonly string[],
	isCode: boolean,
	widthOf: WidthOf,
) {
	const { text, width, letters } = widestOf(
		cells.map((text) => textOf(text, kind)),
		widthOf,
		isCode,
	);
	const [words, of] = widthsIn(grid, [
		{ text, as: isCode ? "code" : kind },
		{ text: oneLine(name), as: "name" },
	]);
	const more = kind === "text" ? longest / letters : 1;
	const wide =
		(kind === "text" ? words : Math.max(words, width)) * Math.max(more, 1);
	return Math.ceil(Math.max(wide, of + SIGN) + 2 * BESIDE);
}
