// The values of an array that are here: they come in pieces as they are needed, and those far from what is seen go again.
import {
	type ArraySummary,
	type ArrayValues,
	type Asked,
	type Box,
	type Lay,
	number,
	numberIn,
	type Place,
	sampleOf,
} from "./array";
import { Cells, type Level, type Stretch } from "./cells";

/** So many rows and columns of the service are in one piece. */
export type Cut = { rows: number; columns: number };
/** Of an array with one axis each value is a row of its own. */
export const ACROSS: Cut = { rows: 100, columns: 200 };
export const ALONG: Cut = { rows: 1000, columns: 1 };
/** Of texts the service gives fewer letters each, the more of them are asked for at once: of a thousand the first 2,000 of each. */
export const WORDS: Cut = { rows: 100, columns: 10 };
export const cutOf = (dtype: string, lay: Lay) =>
	lay.isWrapped ? ALONG : dtype === "text" ? WORDS : ACROSS;
/** So many requests at once: what was passed by in between is not asked for. */
const AT_ONCE = 2;
/** No more than so many values are counted here. */
const COUNTED = 1_000_000;
/** So many pieces are kept. */
const KEPT = 80;
/** So many long texts are fetched at once, one by one as the service gives them whole, and so many at most. */
const TOGETHER = 8;
const LONG = 1000;
/** So many rows and columns the service gives at most. Of values no more are asked for at once than are in one piece. */
const MOST = { rows: 1000, columns: 200 };

type Read = (
	window: Omit<Asked, "name" | "at" | "summary">,
) => Promise<ArrayValues>;

/** The values of one piece as numbers, which it has for good. */
const numbers = new WeakMap<object, Float64Array>();
const numbersIn = (piece: readonly (readonly string[])[]) => {
	const known = numbers.get(piece);
	if (known) return known;
	const all = Float64Array.from(piece, ([text]) => numberIn(text));
	numbers.set(piece, all);
	return all;
};

export class Tiles {
	readonly #pieces = new Map<string, readonly (readonly string[])[]>();
	readonly #asked = new Set<string>();
	#wanted: readonly string[] = [];
	#version = 0;
	readonly #heard = new Set<() => void>();
	/** Why some of those that are wanted now did not come. */
	failure?: string;
	/** The least and the greatest number that has come so far: where nobody knows those of the array, no number is longer than these. */
	ends?: readonly [string, string];
	/** Among many a text with so many letters can be longer in the file. */
	#cutAt = Number.POSITIVE_INFINITY;
	readonly reads: Read;
	/** What is seen of more values than there are pixels. */
	readonly cells: Cells;
	/** In cells of this size somebody sees it now. */
	#level?: Level;
	constructor(
		readonly cut: Cut,
		read: Read,
		/** All rows and columns that the service has. */
		all = { rows: 1, columns: 1 },
	) {
		this.reads = async (window) => {
			const page = await read(window);
			this.#cuts(page);
			return page;
		};
		this.cells = new Cells(all, this.reads, (cells) => {
			for (const row of cells ? [...cells.least, ...cells.greatest] : [])
				this.#reaches(row);
			this.#tells();
		});
	}
	subscribe = (hear: () => void) => {
		this.#heard.add(hear);
		return () => void this.#heard.delete(hear);
	};
	version = () => this.#version;
	/** As the service has it; undefined while it is on its way. */
	at = ({ row, column }: Place): string | undefined => {
		const { rows, columns } = this.cut;
		const piece = this.#pieces.get(
			`${Math.floor(row / rows)} ${Math.floor(column / columns)}`,
		);
		return piece?.[row % rows]?.[column % columns];
	};
	/** The pieces that are here of what is in sight, and where each begins. */
	within = ({ top, foot, left, right }: Box) => {
		const { rows, columns } = this.cut;
		const all: {
			row: number;
			column: number;
			piece: readonly (readonly string[])[];
		}[] = [];
		for (let y = Math.floor(top / rows); y * rows <= foot; y++)
			for (let x = Math.floor(left / columns); x * columns <= right; x++) {
				const piece = this.#pieces.get(`${y} ${x}`);
				if (piece) all.push({ row: y * rows, column: x * columns, piece });
			}
		return all;
	};
	/** What a line from one value to another is drawn by: by the values, and where these are on their way by cells of at most so many of them. */
	over = (
		level: Level | undefined,
		from: number,
		to: number,
		most?: number,
	): Stretch[] => {
		if (level) return this.cells.over(level, from, to, most);
		const { rows } = this.cut;
		const all: Stretch[] = [];
		for (let y = Math.floor(from / rows); y * rows <= to; y++) {
			const [first, last] = [
				Math.max(y * rows, from),
				Math.min((y + 1) * rows - 1, to),
			];
			const piece = this.#pieces.get(`${y} 0`);
			if (!piece) {
				all.push(...this.cells.instead(first, last, most));
				continue;
			}
			const values = numbersIn(piece);
			all.push({
				row: y * rows,
				each: 1,
				from: first,
				to: last,
				least: values,
				greatest: values,
			});
		}
		return all;
	};
	/** From where to where there is nothing to draw it by yet. */
	gaps = (
		level: Level | undefined,
		from: number,
		to: number,
		most?: number,
	) => {
		const all: [from: number, to: number][] = [];
		let next = from;
		for (const one of this.over(level, from, to, most)) {
			if (one.from > next) all.push([next, one.from - 1]);
			next = Math.max(next, one.to + 1);
		}
		if (next <= to) all.push([next, to]);
		return all;
	};
	/** All of these are here, whatever is wanted. */
	isHere = (level: Level | undefined, box: Box) =>
		level
			? this.cells.isHere(level, box)
			: this.#keysIn(box).every((key) => this.#pieces.has(key));
	/** All that is in sight is here. */
	isWhole = () =>
		this.#level
			? this.cells.isWhole()
			: this.#wanted.length > 0 &&
				this.#wanted.every((key) => this.#pieces.has(key));
	#sums?: ArraySummary;
	/** What all of them come to as soon as they are here, in cells or each of them, and before the service has counted them. */
	sums = (): ArraySummary | undefined => {
		const known = this.#sums ?? this.cells.sums();
		const { rows, columns } = this.cells.all;
		if (known || rows * columns > COUNTED) return known;
		const all = { top: 0, foot: rows - 1, left: 0, right: columns - 1 };
		const pieces = this.within(all);
		const have = pieces.reduce(
			(sum, { piece }) => sum + piece.length * (piece[0]?.length ?? 0),
			0,
		);
		if (have === rows * columns)
			this.#sums = sampleOf(pieces.flatMap(({ piece }) => piece.flat()));
		return this.#sums;
	};
	/** Why something that is wanted now did not come. */
	why = () => (this.#level && this.cells.failure) ?? this.failure;
	/** The first piece came with something else. */
	takes = (page: ArrayValues) => {
		const { from, left, values } = page;
		const { rows, columns } = this.cut;
		this.#cuts(page);
		if (from % rows === 0 && left % columns === 0 && values.length > 0)
			this.#keeps(`${from / rows} ${left / columns}`, values);
	};
	/** What is in sight in cells, and the value that the keys are on. */
	wantsCells = (level: Level, box: Box, here?: Place) => {
		const was = this.why();
		if (here)
			this.#wants([
				{
					top: here.row,
					foot: here.row,
					left: here.column,
					right: here.column,
				},
			]);
		else {
			this.#wanted = [];
			this.failure = undefined;
		}
		this.#level = level;
		this.cells.wants(level, box);
		this.#mends(was);
	};
	/** What is in sight, as the service has it. */
	wants = (...boxes: readonly Box[]) => {
		const was = this.why();
		this.#level = undefined;
		this.cells.rests();
		this.#wants(boxes);
		this.#mends(was);
	};
	/** Who goes on leaves behind what did not come. Of nothing else is told here: whoever shows them sees what is here, and would be drawn twice. */
	#mends(was: string | undefined) {
		if (was !== this.why()) this.#tells();
	}
	#keysIn({ top, foot, left, right }: Box) {
		const { rows, columns } = this.cut;
		const all: string[] = [];
		for (let y = Math.floor(top / rows); y * rows <= foot; y++)
			for (let x = Math.floor(left / columns); x * columns <= right; x++)
				all.push(`${y} ${x}`);
		return all;
	}
	#wants(boxes: readonly Box[]) {
		const all = boxes.flatMap((box) => this.#keysIn(box));
		const isOther = all.join() !== this.#wanted.join();
		if (isOther) this.failure = undefined;
		this.#wanted = all;
		// Those that are kept the longest without being wanted go first.
		for (const key of all) {
			const piece = this.#pieces.get(key);
			if (!piece) continue;
			this.#pieces.delete(key);
			this.#pieces.set(key, piece);
		}
		this.#asks();
	}
	/** Nobody looks at these any more: what has not been asked for is not asked for. */
	rests = () => {
		this.#wanted = [];
		this.cells.rests();
	};
	again = () => {
		this.failure = undefined;
		this.#asks();
		this.cells.again();
		this.#tells();
	};
	/** All values of a box, row by row, also those that are not kept here. */
	each = async (
		{ top, foot, left, right }: Box,
		takes: (row: readonly string[]) => void,
		/** Whether somebody still waits for them. */
		isWanted: () => boolean = () => true,
		/** Long texts as they are in the file. */
		isWhole = false,
	) => {
		const across = right - left + 1;
		let long = 0;
		const gives = async (lines: string[][], from: number) => {
			const cut = lines.flatMap((line, i) =>
				line.flatMap((text, column) =>
					isWhole && text.length >= this.#cutAt ? [{ i, column }] : [],
				),
			);
			long += cut.length;
			if (long > LONG)
				throw new Error(
					`more than ${number(LONG)} of these texts are longer than ${number(this.#cutAt)} letters. Copy fewer of them at once.`,
				);
			for (let at = 0; at < cut.length; at += TOGETHER)
				await Promise.all(
					cut.slice(at, at + TOGETHER).map(async ({ i, column }) => {
						lines[i][column] = await this.#whole(from + i, left + column);
					}),
				);
			lines.forEach(takes);
		};
		const values = this.cut.rows * this.cut.columns;
		const limit = Math.max(
			Math.min(MOST.rows, Math.floor(values / Math.min(across, MOST.columns))),
			1,
		);
		for (let from = top; from <= foot && isWanted(); from += limit) {
			const rows = Math.min(limit, foot - from + 1);
			const lines = this.#here(from, rows, left, right);
			if (lines.every((line) => line.length === across)) {
				await gives(lines, from);
				continue;
			}
			for (const line of lines) line.length = 0;
			for (let at = left; at <= right; at += MOST.columns) {
				const { values } = await this.reads({
					from,
					limit: rows,
					left: at,
					across: Math.min(MOST.columns, right - at + 1),
				});
				if (values.length !== rows) throw new Error("it could not be read.");
				values.forEach((row, i) => void lines[i].push(...row));
			}
			await gives(lines, from);
		}
	};
	/** One that stands alone in an answer is whole, but for one that is as long as an answer can be. */
	async #whole(row: number, column: number) {
		const { values, texts_cut_at } = await this.reads({
			from: row,
			limit: 1,
			left: column,
			across: 1,
		});
		const text = values[0]?.[0];
		if (text === undefined) throw new Error("it could not be read.");
		if (texts_cut_at !== null)
			throw new Error(
				`one of these texts is longer than ${number(texts_cut_at)} letters.`,
			);
		return text;
	}
	/** Of these rows what is kept here, each up to the first value that is not. */
	#here(from: number, rows: number, left: number, right: number) {
		return Array.from({ length: rows }, (_, i) => {
			const line: string[] = [];
			for (let column = left; column <= right; column++) {
				const text = this.at({ row: from + i, column });
				if (text === undefined) break;
				line.push(text);
			}
			return line;
		});
	}
	#asks() {
		for (const key of this.#wanted) {
			if (this.#asked.size >= AT_ONCE || this.failure) return;
			if (!this.#pieces.has(key) && !this.#asked.has(key))
				void this.#asksFor(key);
		}
	}
	async #asksFor(key: string) {
		this.#asked.add(key);
		const [y, x] = key.split(" ").map(Number);
		const { rows, columns } = this.cut;
		try {
			const { values } = await this.reads({
				from: y * rows,
				limit: rows,
				left: x * columns,
				across: columns,
			});
			if (values.length === 0)
				throw new Error("These values could not be read.");
			this.#keeps(key, values);
			for (const old of this.#pieces.keys()) {
				if (this.#pieces.size <= KEPT) break;
				// By the first one it is told how wide names are, and whether texts are sequences.
				if (old !== "0 0" && !this.#wanted.includes(old))
					this.#pieces.delete(old);
			}
		} catch (error) {
			// Whoever has gone on is not stopped by what they have only passed by.
			if (this.#wanted.includes(key)) this.failure = (error as Error).message;
		}
		this.#asked.delete(key);
		this.#asks();
		this.#tells();
	}
	#cuts({ texts_cut_at }: ArrayValues) {
		this.#cutAt = Math.min(this.#cutAt, texts_cut_at ?? this.#cutAt);
	}
	#keeps(key: string, values: ArrayValues["values"]) {
		this.#pieces.set(key, values);
		for (const row of values) this.#reaches(row);
	}
	#reaches(row: readonly (string | null)[]) {
		let [least, greatest] = this.ends ?? [];
		let [low, high] = this.ends?.map(Number) ?? [Infinity, -Infinity];
		for (const text of row) {
			const value = Number(text ?? Number.NaN);
			if (text === null || !Number.isFinite(value)) continue;
			if (value < low) [low, least] = [value, text];
			if (value > high) [high, greatest] = [value, text];
		}
		if (
			least !== undefined &&
			greatest !== undefined &&
			(least !== this.ends?.[0] || greatest !== this.ends[1])
		)
			this.ends = [least, greatest];
	}
	#tells() {
		this.#version++;
		for (const hear of this.#heard) hear();
	}
}
