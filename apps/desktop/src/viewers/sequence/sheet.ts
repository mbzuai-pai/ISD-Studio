// The letters that are here of a file of sequences: they come in pieces, as they are needed, and those far from what is seen go again.
import type { Box, Entry, SequencePage, Window } from "./sequence";

/** So many records are asked for at a time, and so many letters of each: an answer holds no more. */
export const ROWS = 100;
export const ACROSS = 5000;
/** So many requests at once: what was passed by in between is not asked for. */
const AT_ONCE = 2;
/** So many pieces are kept. */
const KEPT = 120;

/** What is known of a record without its letters. */
export type Known = Omit<Entry, "sequence" | "structure">;
type Piece = {
	rows: readonly Pick<Entry, "sequence" | "structure">[];
	used: number;
};

/** What no sequence has: the brackets of a structure, and the signs of Infernal for what stands between them. */
const BRACKETS = /[()[\]{}<>,:]/;

export class Sheet {
	readonly #pieces = new Map<string, Piece>();
	readonly #known = new Map<number, Known>();
	/** Which of them have brackets for letters. */
	readonly #folds = new Set<number>();
	readonly #asked = new Set<string>();
	#wanted: readonly string[] = [];
	#time = 0;
	#version = 0;
	readonly #heard = new Set<() => void>();
	/** Why some of those that are wanted now did not come. */
	failure?: string;
	constructor(
		/** So many records there are in it, and so many letters in the longest of them. */
		readonly rows: number,
		readonly longest: number,
		readonly reads: (window: Window) => Promise<SequencePage>,
		/** So many records come with a piece. */
		readonly size = ROWS,
	) {}
	/** For one of its records alone: its letters come without those of the others, and the ones that are here are there too. */
	only = (row: number): Sheet => {
		const own = new Sheet(this.rows, this.longest, this.reads, 1);
		const known = this.#known.get(row);
		if (known) own.knows(row, known);
		if (this.isFold(row)) own.#folds.add(row);
		for (const [key, { rows }] of this.#pieces) {
			const [y, x] = key.split(" ").map(Number);
			const there = rows[row - y * this.size];
			if (there) own.#pieces.set(`${row} ${x}`, { rows: [there], used: 0 });
		}
		return own;
	};
	subscribe = (hear: () => void) => {
		this.#heard.add(hear);
		return () => void this.#heard.delete(hear);
	};
	version = () => this.#version;
	/** What came with something else. */
	takes = ({ from, rows }: SequencePage, left: number) => {
		rows.forEach(({ sequence, structure, ...known }, i) => {
			this.#known.set(from + i, known);
			this.#looks(from + i, sequence);
		});
		if (from % this.size === 0 && left % ACROSS === 0)
			this.#pieces.set(`${from / this.size} ${left / ACROSS}`, {
				rows,
				used: ++this.#time,
			});
	};
	#looks(row: number, sequence: string) {
		if (!this.#folds.has(row) && BRACKETS.test(sequence)) this.#folds.add(row);
	}
	/**
	 * A structure that is a record of its own, as some alignments have it, as far as its letters have been read: there a dot is a base
	 * that pairs with none, and no gap.
	 */
	isFold = (row: number) => this.#folds.has(row);
	known = (row: number) => this.#known.get(row);
	knows = (row: number, known: Known) => {
		this.#known.set(row, known);
	};
	/** Nothing where it has not come, and "" beyond the end of the record. */
	letterAt = (row: number, column: number) =>
		this.#rowOf(row, column)?.sequence.charAt(column % ACROSS);
	bracketAt = (row: number, column: number) =>
		this.#rowOf(row, column)?.structure?.charAt(column % ACROSS) ?? "";
	#rowOf = (row: number, column: number) =>
		this.#pieces.get(
			`${Math.floor(row / this.size)} ${Math.floor(column / ACROSS)}`,
		)?.rows[row % this.size];
	/** Of a record from here to there, as far as it has come: a blank stands for what is missing. */
	lettersOf = (row: number, from: number, to: number) => {
		let all = "";
		for (let at = from; at <= to; ) {
			const end = Math.min(to, (Math.floor(at / ACROSS) + 1) * ACROSS - 1);
			const part = this.#rowOf(row, at)?.sequence.slice(
				at % ACROSS,
				(end % ACROSS) + 1,
			);
			all += part ?? " ".repeat(end - at + 1);
			at = end + 1;
		}
		return all;
	};

	#keysOf({ top, foot, left, right }: Box) {
		const keys: string[] = [];
		const last = Math.min(foot, this.rows - 1);
		const { size: each } = this;
		for (let y = Math.floor(Math.max(top, 0) / each); y * each <= last; y++)
			for (
				let x = Math.floor(Math.max(left, 0) / ACROSS);
				x * ACROSS <= Math.min(right, Math.max(this.longest - 1, 0));
				x++
			)
				keys.push(`${y} ${x}`);
		return keys;
	}
	wants = (...boxes: readonly Box[]) => {
		const keys = [...new Set(boxes.flatMap((box) => this.#keysOf(box)))];
		if (keys.join() !== this.#wanted.join()) this.failure = undefined;
		const wasHere = this.isHere();
		this.#wanted = keys;
		for (const key of keys) {
			const piece = this.#pieces.get(key);
			if (piece) piece.used = ++this.#time;
		}
		this.#asks();
		// Else nobody would draw that something is missing now.
		if (this.isHere() !== wasHere) this.#tells();
	};
	isHere = () => this.#wanted.every((key) => this.#pieces.has(key));
	again = () => {
		this.failure = undefined;
		this.#asks();
		this.#tells();
	};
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
		try {
			await this.#reads(y * this.size, this.size, x * ACROSS, ACROSS);
		} catch (error) {
			// Whoever has gone on is not stopped by what they have only passed by.
			if (this.#wanted.includes(key)) this.failure = (error as Error).message;
		}
		this.#asked.delete(key);
		this.#drops();
		this.#asks();
		this.#tells();
	}
	/** An answer can have fewer records than were asked for: the rest is asked for then. */
	async #reads(from: number, limit: number, left: number, across: number) {
		const rows: Entry[] = [];
		const end = Math.min(from + limit, this.rows);
		let page: SequencePage | undefined;
		while (from + rows.length < end) {
			page = await this.reads({
				from: from + rows.length,
				limit: end - from - rows.length,
				left,
				across,
			});
			if (page.rows.length === 0)
				throw new Error("These sequences could not be read.");
			rows.push(...page.rows);
		}
		if (page) this.takes({ ...page, from, rows }, left);
	}
	#drops() {
		if (this.#pieces.size <= KEPT) return;
		const old = [...this.#pieces]
			.filter(([key]) => !this.#wanted.includes(key))
			.sort(([, a], [, b]) => a.used - b.used);
		for (const [key] of old.slice(0, this.#pieces.size - KEPT))
			this.#pieces.delete(key);
	}
	/** Goes through the letters of some records, also those that are not kept here, as long as somebody wants them. */
	each = async (
		{ top, foot, left, right }: Box,
		takes: (entry: Entry, row: number) => void,
		{
			begins,
			isWanted = () => true,
		}: {
			/** One that is long is read in parts: this is told before the second one. */
			begins?: (entry: Entry) => void;
			isWanted?: () => boolean;
		} = {},
	) => {
		const across = right - left + 1;
		/** So many letters an answer holds. */
		const most = 1_000_000;
		for (let row = top; row <= foot && isWanted(); ) {
			if (across > most) {
				let letters = "";
				let entry: Entry | undefined;
				for (let from = left; from <= right; from += most) {
					const page = await this.reads({
						from: row,
						limit: 1,
						left: from,
						across: Math.min(most, right - from + 1),
					});
					entry = page.rows[0];
					if (!entry) throw new Error("these sequences could not be read.");
					letters += entry.sequence;
					if (entry.length <= from + most) break;
					if (from === left) begins?.(entry);
					if (!isWanted()) return;
				}
				this.#looks(row, letters);
				if (entry) takes({ ...entry, sequence: letters, structure: null }, row);
				row++;
				continue;
			}
			const page = await this.reads({
				from: row,
				limit: Math.min(foot - row + 1, 1000),
				left,
				across,
			});
			if (page.rows.length === 0)
				throw new Error("these sequences could not be read.");
			for (const entry of page.rows) {
				this.#looks(row, entry.sequence);
				takes(entry, row++);
			}
		}
	};
	#tells() {
		this.#version++;
		for (const hear of this.#heard) hear();
	}
}
