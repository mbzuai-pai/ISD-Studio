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

/** What a text takes in a cell, in pixels, letter by letter: only in numbers is each digit as wide as the next. */
export type WidthOf = (text: string, as: "text" | "number" | "code") => number;
const LETTERS = [
	...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)),
	..."…↵−µ∆αβ",
];
/** One that was not measured is as wide as it is high. */
const OTHER = 14;
function lettersIn(grid: Element): WidthOf {
	// Ten of them: one alone would be rounded.
	const lettersAs = (as: "text" | "number") => {
		const each = widthsIn(
			grid,
			LETTERS.map((letter) => ({ text: letter.repeat(10), as })),
		);
		return new Map(LETTERS.map((letter, i) => [letter, each[i] / 10]));
	};
	const of = { text: lettersAs("text"), number: lettersAs("number") };
	const [code] = widthsIn(grid, [{ text: "A".repeat(10), as: "code" }]);
	return (text, as) => {
		if (as === "code") return (text.length * code) / 10;
		let all = 0;
		for (const letter of text) all += of[as].get(letter) ?? OTHER;
		return all;
	};
}

/** Letter by letter is only near to a text as it is drawn, where some letters stand closer: so many are measured as a whole. */
const NEAR = 10;
/** The widest texts of one column, and what it needs for the longest one in the file. */
function widestOf(
	texts: readonly string[],
	widthOf: WidthOf,
	as: "text" | "number" | "code",
	longest: number,
) {
	const all = new Map<string, number>();
	/** So many has the longest one that is here. */
	let letters = 1;
	for (const text of texts) {
		all.set(text, widthOf(text, as));
		letters = Math.max(letters, text.length);
	}
	const widest = [...all]
		.sort(([, a], [, b]) => b - a)
		.slice(0, as === "text" ? NEAR : 1);
	return {
		words: widest.map(([text]) => ({ text, as })),
		/** By what these take as they are drawn. */
		needs: (drawn: readonly number[]) => {
			const width = Math.max(0, ...drawn);
			// No less than its cell reckons with, or it would have no room for it. And no more is shown of a number than of these.
			if (as === "number") return Math.max(width, widest[0]?.[1] ?? 0);
			// Rows that are not here yet can have longer cells, and what is longer in a name is often its number.
			const each = Math.max(width / letters, widthOf("0", as));
			return width + Math.max(longest - letters, 0) * each;
		},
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
	const widthOf = lettersIn(grid);
	const shown = columns.map(({ kind, longest }, column) =>
		widestOf(
			cells[column].map((text) => textOf(text, kind)),
			widthOf,
			codes.has(column) ? "code" : kind,
			longest,
		),
	);
	const names = widthsIn(
		grid,
		columns.map((_, column) => ({
			text: oneLine(nameOf(columns, column)),
			as: "name",
		})),
	);
	// All of them at once: the page is laid out once for it.
	const drawn = widthsIn(
		grid,
		shown.flatMap(({ words }) => words),
	);
	let from = 0;
	const needed = shown.map(({ words, needs }, column) => {
		const width = needs(drawn.slice(from, from + words.length));
		from += words.length;
		const wide = Math.max(names[column] + SIGN, width);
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
	const { words, needs } = widestOf(
		cells.map((text) => textOf(text, kind)),
		widthOf,
		isCode ? "code" : kind,
		longest,
	);
	const [of, ...drawn] = widthsIn(grid, [
		{ text: oneLine(name), as: "name" },
		...words,
	]);
	return Math.ceil(Math.max(needs(drawn), of + SIGN) + 2 * BESIDE);
}
