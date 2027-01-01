// How a line is laid out: where each of its letters stands, and in which rows it is wrapped. All letters have one width, but for those
// that the font of the code does not have. Pure: it is told how wide they are.
import { HIDDEN, LIKE_A_SPACE, nameOf } from "@/design-system/hidden";

/** The height of a row, in pixels. */
export const ROW = 18;

export type Letters = {
	/** Of a letter of the font, in pixels. */
	cell: number;
	/** Of any other. */
	widthOf: (letters: string) => number;
	/** It is code: a space that is none is an error there. */
	isCode: boolean;
};
/** One letter that is drawn, or the sign that stands for one. */
type Unit = { from: number; x: number; shown?: string };
export type Line = {
	text: string;
	width: number;
	cell: number;
	/** Undefined where every letter is as wide as the others. */
	units?: readonly Unit[];
};

const PLAIN = /^[\x20-\x7e]*$/;
/** Nothing that is written with these letters has something in one that is not seen. Others need it, as the joiners of Persian or Hindi. */
const NEEDS_NONE =
	/^[\p{Script=Common}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** But for a picture that is made of several: joined ones, a digit in its box, and the flag of a part of a country. */
const PICTURES =
	/^(?:\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}?(?:\u200d\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}?)*|[\d#*]\ufe0f?\u20e3|\u{1f3f4}[\u{e0061}-\u{e007a}]{5,6}\u{e007f})$/u;
const parts = new Intl.Segmenter("en", { granularity: "grapheme" });
/** From one stop of a tab to the next, in letters. */
const tabOf = ({ isCode }: Letters) => (isCode ? 4 : 8);

export function lineOf(text: string, letters: Letters): Line {
	const { cell, widthOf, isCode } = letters;
	if (PLAIN.test(text)) return { text, cell, width: text.length * cell };
	const units: Unit[] = [];
	let x = 0;
	const adds = (from: number, letter: string) => {
		const isHidden =
			HIDDEN.test(letter) || (isCode && LIKE_A_SPACE.test(letter));
		if (letter === "\t") {
			const tab = tabOf(letters) * cell;
			units.push({ from, x, shown: "" });
			x = (Math.floor(x / tab + 0.01) + 1) * tab;
		} else if (isHidden && [...letter].length === 1) {
			const shown = nameOf(letter);
			units.push({ from, x, shown });
			// Its frame takes some room too.
			x += (shown.length + 1) * cell;
		} else {
			units.push({ from, x });
			x += PLAIN.test(letter) ? cell * letter.length : widthOf(letter);
		}
	};
	for (const { segment, index } of parts.segment(text)) {
		const isParted =
			segment.length > 1 &&
			HIDDEN.test(segment) &&
			NEEDS_NONE.test(segment) &&
			!PICTURES.test(segment);
		if (!isParted) {
			adds(index, segment);
			continue;
		}
		let from = index;
		for (const letter of segment) {
			adds(from, letter);
			from += letter.length;
		}
	}
	return { text, cell, width: x, units };
}

/** The last of them that is not behind this, by a measure that grows along them. */
function lastUnit(
	units: readonly Unit[],
	by: (unit: Unit) => number,
	most: number,
) {
	let [low, high] = [0, units.length - 1];
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (by(units[middle]) <= most) low = middle;
		else high = middle - 1;
	}
	return low;
}
/** Where a letter stands, from the beginning of its line, in pixels. */
export function xOf({ text, cell, width, units }: Line, at: number) {
	if (at >= text.length) return width;
	if (!units) return at * cell;
	return units[lastUnit(units, ({ from }) => from, at)].x;
}
/** The letter that stands at a place. */
export function letterAt({ text, cell, width, units }: Line, x: number) {
	if (x >= width) return text.length;
	if (x <= 0) return 0;
	if (!units) return Math.floor(x / cell);
	return units[lastUnit(units, ({ x }) => x, x)].from;
}
/** The next place between two letters, or the one before. */
export function beside({ text, units }: Line, at: number, way: 1 | -1) {
	const to = Math.min(at, text.length) + way;
	if (to <= 0) return 0;
	if (to >= text.length) return text.length;
	if (!units) return to;
	const on = lastUnit(units, ({ from }) => from, to);
	return way < 0 || units[on].from === to
		? units[on].from
		: (units[on + 1]?.from ?? text.length);
}
/** How many letters stand between two places. */
export const lettersIn = ({ units }: Line, from: number, to: number) =>
	units?.filter((unit) => unit.from >= from && unit.from < to).length ??
	to - from;
/** The place between two letters that is nearest. */
export function nearest(line: Line, x: number) {
	const at = letterAt(line, x);
	const next = beside(line, at, 1);
	return x - xOf(line, at) > xOf(line, next) - x ? next : at;
}

/** A part of a line that is drawn in one row, so far from the left. */
export type Row = { from: number; to: number; indent: number };
/** The line in one row, or in as many as it needs in so much room. What goes on stands under where the line begins. */
export function rowsOf(line: Line, room?: number): readonly Row[] {
	const { text } = line;
	const whole = { from: 0, to: text.length, indent: 0 };
	if (room === undefined || line.width <= room) return [whole];
	const indent = Math.min(
		xOf(line, Math.max(text.search(/\S/), 0)),
		Math.floor(room / 2 / line.cell) * line.cell,
	);
	const rows: Row[] = [];
	for (let from = 0; from < text.length; ) {
		const lead = rows.length > 0 ? indent : 0;
		// Widths are sums of parts of a pixel.
		const end = letterAt(line, xOf(line, from) + room - lead + 0.01);
		let to = Math.max(end, beside(line, from, 1));
		if (to < text.length) {
			// After a word, where that leaves no more than half of the row empty.
			// Only in this row: a line without a space would be gone through once for each of them.
			const space = from + text.slice(from, to + 1).lastIndexOf(" ");
			if (space > from && xOf(line, space) - xOf(line, from) > room / 2)
				to = space + 1;
			while (text[to] === " ") to++;
		}
		rows.push({ from, to, indent: lead });
		from = to;
	}
	return rows;
}
/** The row that a place between two letters is in: at the end of one it is at the beginning of the next. */
export function rowAt(rows: readonly Row[], at: number) {
	const row = rows.findIndex(({ to }) => at < to);
	return row < 0 ? rows.length - 1 : row;
}

/** Letters that are drawn together at a place. */
export type Run = { from: number; to: number; x: number; sign?: string };
/** From one letter to another, parted where something else begins. */
export function runsOf(
	line: Line,
	from: number,
	to: number,
	borders: readonly number[] = [],
): Run[] {
	const runs: Run[] = [];
	const cuts = [...new Set([from, ...borders, to])]
		.filter((at) => at >= from && at <= to)
		.sort((a, b) => a - b);
	const adds = (from: number, to: number, sign?: string) =>
		to > from && runs.push({ from, to, x: xOf(line, from), sign });
	for (let i = 1; i < cuts.length; i++) {
		let begin = cuts[i - 1];
		const end = cuts[i];
		if (line.units) {
			const { units } = line;
			for (let u = lastUnit(units, ({ from }) => from, begin); ; u++) {
				const unit = units[u];
				if (!unit || unit.from >= end) break;
				if (unit.shown === undefined) continue;
				const next = units[u + 1]?.from ?? line.text.length;
				adds(begin, unit.from);
				// Nothing is drawn for a tab.
				if (unit.shown) adds(Math.max(unit.from, begin), next, unit.shown);
				begin = next;
			}
		}
		adds(begin, end);
	}
	return runs;
}

/** So many letters of a line are shown at most. */
export const SHOWN = 200_000;
export type Laid = {
	line: Line;
	rows: readonly Row[];
	/** The line goes on behind what is shown of it. */
	isShort: boolean;
};
/** So many lines are kept as they are laid out, and as many that were before them: each letter of some takes room. */
const KEPT = 300;
/** How the lines that have been seen are laid out in so much room, or each in one row. */
export class Layout {
	#known = new WeakMap<object, Laid>();
	#before = new WeakMap<object, Laid>();
	#count = 0;
	/** The width of the widest one so far, in pixels. */
	widest = 0;
	constructor(
		readonly letters: Letters,
		readonly room?: number,
	) {}
	of(item: { text: string; cut?: boolean }): Laid {
		const known = this.#known.get(item);
		if (known) return known;
		const before = this.#before.get(item);
		if (before) return this.#keeps(item, before);
		const line = lineOf(item.text.slice(0, SHOWN), this.letters);
		const laid = {
			line,
			rows: rowsOf(line, this.room),
			isShort: item.cut === true || item.text.length > SHOWN,
		};
		this.widest = Math.max(this.widest, line.width);
		return this.#keeps(item, laid);
	}
	#keeps(item: object, laid: Laid) {
		if (this.#count >= KEPT) {
			this.#before = this.#known;
			this.#known = new WeakMap();
			this.#count = 0;
		}
		this.#count++;
		this.#known.set(item, laid);
		return laid;
	}
}
