// The numbers and names around a planar drawing: each stands in the free place nearest to what it belongs to, and one that has
// none is left out (docs/design/workspace-interaction.md, section 13, "Names and numbers"). In pixels, at one size of the drawing:
// they stay as they are while it is moved.
import { type Box, Cells } from "./cells";
import type { Point } from "./layout";
import { isWithin } from "./view";

export type Word<Key> = {
	key: Key;
	text: string;
	width: number;
	height: number;
	/** The middle of what it belongs to. */
	from: Point;
	/** The direction to look in first, in radians. */
	towards: number;
	/** It looks no further round than this to either side; all round where this is left out. */
	spread?: number;
	/** How far from there it begins to look, and gives up. */
	near: number;
	far: number;
	/** Its positions: it may not stand nearer to another part than to them. Left out for a number, which has a tick. */
	isOwn?: (position: number) => boolean;
	/** Which of the areas is its own: it may not stand in another. */
	area?: number;
	/** Where else it can begin to look, in this order. */
	also?: readonly Pick<Word<Key>, "from" | "towards" | "isClear">[];
	/** Whether nothing else is between it and a word that is here. */
	isClear?: (at: Point) => boolean;
	/** Rather over the lines here, which are its own, than nowhere. */
	over?: readonly Point[];
};
export type Placed<Key> = { key: Key; text: string; at: Point };

export const meets = (a: Box, b: Box) =>
	a.x < b.x + b.width &&
	b.x < a.x + a.width &&
	a.y < b.y + b.height &&
	b.y < a.y + a.height;

const cornerOf = (
	{ x, y }: Point,
	{ width, height }: Pick<Box, "width" | "height">,
) => ({ x: x - width / 2, y: y - height / 2 });

/** A name is no further than this from the nearest base of its own, in pixels. */
export const BESIDE = 24;
const DIRECTIONS = 24;
/** 0, then a step to either side, and so on round to the other side. */
const TURNS = Array.from(
	{ length: DIRECTIONS },
	(_, i) =>
		((i % 2 ? 1 : -1) * Math.ceil(i / 2) * 2 * Math.PI) / DIRECTIONS || 0,
);

const SQUARE = 4;
/**
 * A quick look before the bases near a box are gone through one by one: whether some lie in it for certain. In a tiny drawing nearly
 * every place is like that, and there are hundreds of names to try. Where the drawing is so large that this would take much memory,
 * its bases are far apart, and nothing is said.
 */
function crowdOf(bases: readonly Point[]): (box: Box) => boolean {
	const least = { x: Infinity, y: Infinity };
	const most = { x: -Infinity, y: -Infinity };
	for (const { x, y } of bases) {
		least.x = Math.min(least.x, x);
		least.y = Math.min(least.y, y);
		most.x = Math.max(most.x, x);
		most.y = Math.max(most.y, y);
	}
	const columns = Math.floor((most.x - least.x) / SQUARE) + 1;
	const rows = Math.floor((most.y - least.y) / SQUARE) + 1;
	if (!(columns * rows <= 1_000_000)) return () => false;
	// How many lie above and to the left of each corner of the squares.
	const wide = columns + 1;
	const sums = new Uint32Array(wide * (rows + 1));
	for (const { x, y } of bases) {
		const column = Math.floor((x - least.x) / SQUARE);
		const row = Math.floor((y - least.y) / SQUARE);
		sums[(row + 1) * wide + column + 1]++;
	}
	for (let row = 1; row <= rows; row++)
		for (let column = 1; column < wide; column++)
			sums[row * wide + column] +=
				sums[row * wide + column - 1] +
				sums[(row - 1) * wide + column] -
				sums[(row - 1) * wide + column - 1];
	const within = (value: number, end: number) =>
		Math.min(Math.max(value, 0), end);
	return ({ x, y, width, height }) => {
		// The squares that lie in it as a whole.
		const left = within(Math.ceil((x - least.x) / SQUARE), columns);
		const right = within(Math.floor((x + width - least.x) / SQUARE), columns);
		const top = within(Math.ceil((y - least.y) / SQUARE), rows);
		const bottom = within(Math.floor((y + height - least.y) / SQUARE), rows);
		if (right <= left || bottom <= top) return false;
		return (
			sums[bottom * wide + right] -
				sums[top * wide + right] -
				sums[bottom * wide + left] +
				sums[top * wide + left] >
			0
		);
	};
}

/** In the order given: the first ones take their places first. */
export function placed<Key>(
	words: readonly Word<Key>[],
	bases: readonly Point[],
	radius: number,
	/** The outlines of the parts. */
	areas: readonly (readonly (readonly Point[])[])[] = [],
	/** Points of the lines that go across, near enough to each other that no word fits between two; or how to tell. */
	lines: readonly Point[] | ((box: Box) => boolean) = [],
	/** What other words take. */
	standing: readonly Box[] = [],
): Placed<Key>[] {
	const chain = new Cells(Math.max(4 * radius, 24));
	bases.forEach(({ x, y }, index) => {
		chain.put(index, { x, y, width: 0, height: 0 });
	});
	const isFull = crowdOf(bases);
	/** The base nearest to this box, 0 where none is `within` this far, and none at all where one is nearer than `least`. */
	const nearest = (box: Box, least: number, within: number) => {
		let position = 0;
		let distance = within;
		const isTooNear = chain.some(box, within, (index) => {
			const { x, y } = bases[index];
			const across = Math.max(box.x - x, 0, x - box.x - box.width);
			const down = Math.max(box.y - y, 0, y - box.y - box.height);
			const away = Math.hypot(across, down);
			if (away < distance) {
				position = index + 1;
				distance = away;
			}
			return away < least;
		});
		return isTooNear ? undefined : position;
	};
	const across = new Cells(24);
	const points = typeof lines === "function" ? [] : lines;
	points.forEach(({ x, y }, index) => {
		across.put(index, { x, y, width: 0, height: 0 });
	});
	const isOnLine = (box: Box) => {
		if (typeof lines === "function") return lines(box);
		return (
			points.length > 0 &&
			across.some(box, 2, (index) => {
				const { x, y } = points[index];
				return (
					x > box.x - 2 &&
					x < box.x + box.width + 2 &&
					y > box.y - 2 &&
					y < box.y + box.height + 2
				);
			})
		);
	};
	const taken: Box[] = [];
	const places = new Cells(48);
	const isTaken = (box: Box) =>
		places.some(box, 0, (index) => meets(taken[index], box));
	const takes = (box: Box) => {
		places.put(taken.length, box);
		taken.push(box);
	};
	for (const box of standing) takes(box);
	const regions = new Cells(96);
	areas.forEach((outlines, index) => {
		for (const points of outlines) {
			const xs = points.map(({ x }) => x);
			const ys = points.map(({ y }) => y);
			const [x, y] = [Math.min(...xs), Math.min(...ys)];
			const [width, height] = [Math.max(...xs) - x, Math.max(...ys) - y];
			if (points.length > 2) regions.put(index, { x, y, width, height });
		}
	});
	/** Whether most of a word that is here would lie inside another part. */
	const isInAnother = ({ x, y }: Point, width: number, own?: number) =>
		own !== undefined &&
		[-0.25, 0, 0.25].some((share) => {
			const point = { x: x + width * share, y };
			return regions.some(
				{ ...point, width: 0, height: 0 },
				0,
				(index) =>
					index !== own &&
					areas[index].some((outline) => isWithin(outline, point)),
			);
		});
	// In a tiny drawing there is room at its rim or nowhere.
	const step = radius > 2.5 ? 4 : 8;
	const out: Placed<Key>[] = [];
	const placeOf = (word: Word<Key>): Placed<Key> | undefined => {
		const { also = [], over = [], key, text, width, height } = word;
		for (const one of [word, ...also.map((other) => ({ ...word, ...other }))]) {
			const found = placeFrom(one);
			if (found) return found;
		}
		for (const at of over) {
			const box = { ...cornerOf(at, word), width, height };
			if (
				isFull(box) ||
				isTaken(box) ||
				nearest(box, radius + 1, radius + 1) === undefined
			)
				continue;
			takes(box);
			return { key, text, at };
		}
		return undefined;
	};
	const placeFrom = (word: Word<Key>): Placed<Key> | undefined => {
		const { width, height, from, near: first, far, isOwn } = word;
		const turns = TURNS.filter(
			(turn) => Math.abs(turn) <= (word.spread ?? Math.PI) + 1e-9,
		);
		for (let away = first; away <= far; away += step)
			for (const turn of turns) {
				const x = Math.cos(word.towards + turn);
				const y = Math.sin(word.towards + turn);
				// Its edge is this far away, and not its middle.
				const at = {
					x: from.x + x * (away + (Math.abs(x) * width) / 2),
					y: from.y + y * (away + (Math.abs(y) * height) / 2),
				};
				const box = { ...cornerOf(at, word), width, height };
				if (isFull(box) || isTaken(box) || isOnLine(box)) continue;
				const base = nearest(
					box,
					radius + (isOwn ? 3 : 1),
					radius + (isOwn ? BESIDE : 1),
				);
				if (base === undefined || (isOwn && !(base && isOwn(base)))) continue;
				if (isInAnother(at, width, word.area)) continue;
				if (word.isClear?.(at) === false) continue;
				takes(box);
				return { key: word.key, text: word.text, at };
			}
		return undefined;
	};
	for (const word of words) {
		const one = placeOf(word);
		if (one) out.push(one);
	}
	return out;
}
