// A plane cut into squares.
export type Box = { x: number; y: number; width: number; height: number };

/** Things by where they are, so that only the near ones are looked at. */
export class Cells {
	readonly #side: number;
	readonly #has = new Map<number, number[]>();
	constructor(side: number) {
		this.#side = side;
	}
	*#keys({ x, y, width, height }: Box, by = 0) {
		const of = (length: number) => Math.floor(length / this.#side);
		for (let c = of(x - by); c <= of(x + width + by); c++)
			for (let r = of(y - by); r <= of(y + height + by); r++) yield c * 1e6 + r;
	}
	put(index: number, box: Box) {
		for (const key of this.#keys(box)) {
			const has = this.#has.get(key);
			if (has) has.push(index);
			else this.#has.set(key, [index]);
		}
	}
	/** Whether this is so for one that may be this near to the box. It is asked until one says yes, of some more than once. */
	some(box: Box, by: number, is: (index: number) => boolean) {
		for (const key of this.#keys(box, by))
			if (this.#has.get(key)?.some(is)) return true;
		return false;
	}
}
