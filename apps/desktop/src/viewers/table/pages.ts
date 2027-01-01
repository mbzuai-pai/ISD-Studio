// The rows of a table that are here, in one order: they come as they are needed, and those far from what is seen go again.
import type { Query, ReadTable, TablePage, TableRow } from "./table";

/** So many rows are asked for at a time. The service can give fewer: then the rest is asked for next. */
export const PAGE = 200;
/** And so many at most to copy them: the answer holds as many of them as it has room for. */
const COPIED = 10_000;
/** So many requests at once: what was passed by in between is not asked for. */
const AT_ONCE = 2;
/** So many rows are kept. */
const KEPT = 10_000;

export class Pages {
	readonly #rows = new Map<number, TableRow>();
	readonly #asked = new Set<number>();
	/** Rows in sight of which more is needed than what is here, and those that did not come. */
	#parts: readonly number[] = [];
	readonly #tried = new Set<number>();
	#isReading = false;
	#isOther = false;
	#wanted: [number, number] = [0, 0];
	#version = 0;
	readonly #heard = new Set<() => void>();
	/** Why some of the rows that are wanted now did not come. */
	failure?: string;
	constructor(
		readonly read: ReadTable,
		readonly query: Query,
		readonly first: TablePage,
		/** The file is another one by now. */
		readonly onOther: () => void,
	) {
		this.#takes(first);
	}
	subscribe = (hear: () => void) => {
		this.#heard.add(hear);
		return () => void this.#heard.delete(hear);
	};
	version = () => this.#version;
	rowAt = (at: number) => this.#rows.get(at);
	/** All that are here. */
	here = () => [...this.#rows.values()];

	/** From here to there, both of them too. */
	wants = (from: number, to: number) => {
		const [first, last] = this.#wanted;
		if (from !== first || to !== last) this.failure = undefined;
		this.#wanted = [Math.max(from, 0), Math.min(to, this.first.total - 1)];
		this.#asks();
	};
	again = () => {
		this.failure = undefined;
		this.#asks();
		this.#tells();
	};
	/** Goes through all rows of a stretch with these columns whole, also those that are not kept here. */
	each = async (
		from: number,
		to: number,
		columns: readonly number[],
		takes: (row: TableRow) => void,
	) => {
		const isWhole = ({ cut }: TableRow) =>
			!cut?.some((column) => columns.includes(column));
		for (let at = from; at <= to; ) {
			const here = this.#rows.get(at);
			if (here && isWhole(here)) {
				takes(here);
				at++;
				continue;
			}
			const limit = Math.min(COPIED, to - at + 1);
			const { rows } = await this.#page(at, limit, true);
			for (const row of rows) {
				if (!isWhole(row)) throw new Error("A cell in it is too long.");
				takes(row);
			}
			at += rows.length;
		}
	};
	all = async (from: number, to: number, columns: readonly number[]) => {
		const rows: TableRow[] = [];
		await this.each(from, to, columns, (row) => void rows.push(row));
		return rows;
	};
	/** One row, as far as it is given at once. */
	one = async (at: number) => (await this.all(at, at, []))[0];

	/** Of these rows all is wanted, and not only a part: those that were asked for before and have not come are not needed any more. */
	wantsWhole = (places: readonly number[]) => {
		this.#parts = places;
		void this.#asksWhole();
	};
	async #asksWhole() {
		const at = this.#parts.find((at) => !this.#tried.has(at));
		if (at === undefined || this.#isReading) return;
		// Those that stand together come together, as many of them as have room in an answer.
		let to = at;
		while (this.#parts.includes(to + 1)) to++;
		this.#isReading = true;
		try {
			this.#takes(await this.#page(at, to - at + 1, true));
			this.#tells();
		} catch {
			// What is here of it stays.
		}
		// Also where it is still not all.
		this.#tried.add(at);
		this.#isReading = false;
		this.#parts = this.#parts.filter((at) => this.#rows.get(at)?.cut);
		void this.#asksWhole();
	}

	#page = async (from: number, limit: number, whole?: boolean) => {
		const page = await this.read({ from, limit, ...this.query, whole });
		if (page.ref.uri !== this.first.ref.uri) {
			// Several answers can say so at the same time.
			if (!this.#isOther) this.onOther();
			this.#isOther = true;
			throw new Error("The file has changed meanwhile.");
		}
		if (page.from !== from || page.rows.length === 0)
			throw new Error("These rows could not be read.");
		return page;
	};
	#takes({ from, rows }: TablePage) {
		rows.forEach((row, i) => {
			this.#rows.set(from + i, row);
		});
		if (this.#rows.size <= KEPT) return;
		const middle = (this.#wanted[0] + this.#wanted[1]) / 2;
		for (const at of this.#rows.keys())
			if (Math.abs(at - middle) > KEPT / 4) {
				this.#rows.delete(at);
				this.#tried.delete(at);
			}
	}
	#asks() {
		const [first, last] = this.#wanted;
		for (let at = first; at <= last; at++) {
			if (this.#asked.size >= AT_ONCE || this.failure) return;
			if (this.#rows.has(at)) continue;
			// From the beginning of a page on, so that the rows above are there too, unless they are here already.
			const begin = at - (at % PAGE);
			const from = this.#rows.has(begin) ? at : begin;
			if (!this.#asked.has(from)) void this.#asksFor(from);
			at = begin + PAGE - 1;
		}
	}
	async #asksFor(from: number) {
		this.#asked.add(from);
		try {
			this.#takes(await this.#page(from, PAGE));
		} catch (error) {
			// Whoever has gone on is not stopped by rows that they have only passed by.
			const [first, last] = this.#wanted;
			if (from <= last && from + PAGE > first)
				this.failure = (error as Error).message;
		}
		this.#asked.delete(from);
		this.#asks();
		this.#tells();
	}
	#tells() {
		this.#version++;
		for (const hear of this.#heard) hear();
	}
}
