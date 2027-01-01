// The rows of a table that are here, in one order: they come as they are needed, and those far from what is seen go again.
import type { Query, ReadTable, TablePage, TableRow } from "./table";

/** So many rows are asked for at a time. The service can give fewer: then the rest is asked for next. */
export const PAGE = 200;
/** And so many to copy them: the answer holds as many of them as it has room for. */
const COPIED = 10_000;
/** So many requests at once: what was passed by in between is not asked for. */
const AT_ONCE = 2;
/** So many rows are kept. */
const KEPT = 10_000;

export class Pages {
	readonly #rows = new Map<number, TableRow>();
	readonly #asked = new Set<number>();
	readonly #wholes = new Set<number>();
	#isOther = false;
	#wanted: [number, number] = [0, 0];
	#version = 0;
	readonly #heard = new Set<() => void>();
	/** Why the rows that are wanted now did not come. */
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
	/** All rows of a stretch with these columns whole, also those that are not kept here. */
	all = async (from: number, to: number, columns: readonly number[]) => {
		const isWhole = ({ cut }: TableRow) =>
			!cut?.some((column) => columns.includes(column));
		const rows: TableRow[] = [];
		while (from + rows.length <= to) {
			const at = from + rows.length;
			const here = this.#rows.get(at);
			if (here && isWhole(here)) {
				rows.push(here);
				continue;
			}
			const page = await this.#page(at, COPIED, true);
			if (page.rows.length === 0)
				throw new Error("The file has changed meanwhile.");
			for (const row of page.rows.slice(0, to - at + 1)) {
				if (!isWhole(row)) throw new Error("A cell in it is too long.");
				rows.push(row);
			}
		}
		return rows;
	};

	/** A row of which only a part is here, as a whole. */
	whole = async (at: number) => {
		if (this.#wholes.has(at)) return;
		this.#wholes.add(at);
		try {
			const [row] = await this.all(at, at, this.#rows.get(at)?.cut ?? []);
			this.#rows.set(at, row);
			this.#tells();
		} catch {
			// What is here of it stays.
		}
	};

	#page = async (from: number, limit: number, whole?: boolean) => {
		const page = await this.read({ from, limit, ...this.query, whole });
		if (page.ref.uri !== this.first.ref.uri) {
			// Several answers can say so at the same time.
			if (!this.#isOther) this.onOther();
			this.#isOther = true;
			throw new Error("The file has changed meanwhile.");
		}
		return page;
	};
	#takes({ from, rows }: TablePage) {
		rows.forEach((row, i) => {
			this.#rows.set(from + i, row);
		});
		if (this.#rows.size <= KEPT) return;
		const middle = (this.#wanted[0] + this.#wanted[1]) / 2;
		for (const at of this.#rows.keys())
			if (Math.abs(at - middle) > KEPT / 4) this.#rows.delete(at);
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
