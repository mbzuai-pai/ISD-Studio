// The rows or the lines of a long file that are here: they come as they are needed, and those far from what is seen go again.

/** So many are asked for at a time. The service can give fewer: then the rest is asked for next. */
export const PAGE = 200;
/** And so many at most to copy them: the answer holds as many of them as it has room for. */
const COPIED = 10_000;
/** So many requests at once: what was passed by in between is not asked for. */
const AT_ONCE = 2;
/** So many are kept. */
const KEPT = 10_000;

/** Some of them, from a place on and without a gap. */
export type Stretch<Item> = { from: number; items: readonly Item[] };

export class Pages<Item> {
	readonly #items = new Map<number, Item>();
	readonly #asked = new Set<number>();
	/** Those in sight of which more is needed than what is here, and those that did not come. */
	#parts: readonly number[] = [];
	readonly #tried = new Set<number>();
	/** Why the rest of some of them did not come. */
	readonly #missed = new Map<number, string>();
	#isReading = false;
	#wanted: [number, number] = [0, 0];
	#version = 0;
	readonly #heard = new Set<() => void>();
	/** Why some of those that are wanted now did not come. */
	failure?: string;
	constructor(
		first: Stretch<Item>,
		/** So many there are. */
		public total: number,
		/** It asks for at most so many, and with `isWhole` nothing in them is cut. */
		readonly reads: (
			from: number,
			limit: number,
			isWhole?: boolean,
		) => Promise<Stretch<Item>>,
		/** Nothing of it is missing. */
		readonly isWhole: (item: Item) => boolean,
		/** "These rows" */
		readonly what: string,
	) {
		this.takes(first);
	}
	subscribe = (hear: () => void) => {
		this.#heard.add(hear);
		return () => void this.#heard.delete(hear);
	};
	version = () => this.#version;
	itemAt = (at: number) => this.#items.get(at);
	/** All that are here. */
	here = () => [...this.#items.values()];

	/** From here to there, both of them too. */
	wants = (from: number, to: number) => {
		const [first, last] = this.#wanted;
		if (from !== first || to !== last) this.failure = undefined;
		this.#wanted = [Math.max(from, 0), Math.min(to, this.total - 1)];
		this.#asks();
	};
	again = () => {
		this.failure = undefined;
		this.#asks();
		this.tells();
	};
	/** Goes through all of a stretch, also those that are not kept here, with as much of each as is wanted. */
	goesThrough = async (
		from: number,
		to: number,
		isEnough: (item: Item) => boolean,
		takes: (item: Item) => void,
		/** Why not, where the service does not give as much of one. */
		why: string,
	) => {
		for (let at = from; at <= to; ) {
			const here = this.#items.get(at);
			if (here && isEnough(here)) {
				takes(here);
				at++;
				continue;
			}
			const limit = Math.min(COPIED, to - at + 1);
			const { items } = await this.#page(at, limit, true);
			for (const item of items) {
				if (!isEnough(item)) throw new Error(why);
				takes(item);
			}
			at += items.length;
		}
	};

	/** Of these all is wanted, and not only a part: those that were asked for before and have not come are not needed any more. */
	wantsWhole = (places: readonly number[]) => {
		this.#parts = places;
		// Whoever comes back to one that did not come wants it again.
		for (const at of this.#missed.keys())
			if (!places.includes(at)) {
				this.#missed.delete(at);
				this.#tried.delete(at);
			}
		void this.#asksWhole();
	};
	/** Somebody asks for all of it now, and is told where it does not come. */
	asksNow = async (at: number) => {
		this.takes(await this.#page(at, 1, true));
		this.#tried.add(at);
		this.tells();
	};
	/** Why there is no more of it here than there is, where more was asked for. */
	missedOf = (at: number) => this.#missed.get(at);
	/** All of it is here that can be had. */
	isAll = (at: number) => {
		const item = this.#items.get(at);
		return item !== undefined && (this.isWhole(item) || this.#tried.has(at));
	};
	async #asksWhole() {
		const at = this.#parts.find((at) => {
			const item = this.#items.get(at);
			return item && !this.isWhole(item) && !this.#tried.has(at);
		});
		if (at === undefined || this.#isReading) return;
		// Those that stand together come together, as many of them as have room in an answer.
		let to = at;
		while (this.#parts.includes(to + 1)) to++;
		this.#isReading = true;
		try {
			this.takes(await this.#page(at, to - at + 1, true));
		} catch (error) {
			// What is here of it stays.
			this.#missed.set(at, (error as Error).message);
		}
		// Also where it is still not all.
		this.#tried.add(at);
		this.#isReading = false;
		this.tells();
		void this.#asksWhole();
	}

	#page = async (from: number, limit: number, isWhole?: boolean) => {
		const page = await this.reads(from, limit, isWhole);
		if (page.from !== from || page.items.length === 0)
			throw new Error(`${this.what} could not be read.`);
		return page;
	};
	protected takes({ from, items }: Stretch<Item>) {
		items.forEach((item, i) => {
			this.#items.set(from + i, item);
			// The last line of a file that grows can be longer than when all of it was asked for.
			this.#tried.delete(from + i);
			this.#missed.delete(from + i);
		});
		void this.#asksWhole();
		if (this.#items.size <= KEPT) return;
		const middle = (this.#wanted[0] + this.#wanted[1]) / 2;
		for (const at of this.#items.keys())
			if (Math.abs(at - middle) > KEPT / 4) {
				this.#items.delete(at);
				this.#tried.delete(at);
			}
	}
	#asks() {
		const [first, last] = this.#wanted;
		for (let at = first; at <= last; at++) {
			if (this.#asked.size >= AT_ONCE || this.failure) return;
			if (this.#items.has(at)) continue;
			// From the beginning of a page on, so that those above are there too, unless they are here already.
			const begin = at - (at % PAGE);
			const from = this.#items.has(begin) ? at : begin;
			if (!this.#asked.has(from)) void this.#asksFor(from);
			at = begin + PAGE - 1;
		}
	}
	async #asksFor(from: number) {
		this.#asked.add(from);
		try {
			this.takes(await this.#page(from, PAGE));
		} catch (error) {
			// Whoever has gone on is not stopped by what they have only passed by.
			const [first, last] = this.#wanted;
			if (from <= last && from + PAGE > first)
				this.failure = (error as Error).message;
		}
		this.#asked.delete(from);
		this.#asks();
		this.tells();
	}
	protected tells() {
		this.#version++;
		for (const hear of this.#heard) hear();
	}
}
