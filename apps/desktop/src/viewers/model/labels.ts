// What is written on a model: which words, what each of them leads to, and where they stand. A word is beside what it names with a
// short line to it, or on it where that is large enough; a base in a helix has its neighbours all round, and a word that only stood
// near it would name one of them.
import type { Range } from "../structure/elements";
import { begun, rangesText } from "../structure/say";
import { positionsIn } from "../structure/selection";
import type { Size } from "./camera";
import { type Copy, chainText, type ModelFile, signOf } from "./file";
import { length, less, mean, type Vec } from "./model";
import { endsOf, middleOf, traceOf, trunkOf } from "./shape";

/** A place that a word can lead to, and the side of it that is free: away from this other one. */
export type Spot = {
	at: Vec;
	from?: Vec;
	/** What is there is so thick, in ångströms from its middle. */
	thick: number;
	/** What is seen there, unless something stands before it. */
	residue?: number;
	/** Where it is seen, if not in the middle. */
	seen?: Vec;
	/** It is on the line between these two. */
	along?: readonly [Vec, Vec];
};
/** So many places along a chain its name can lead to. */
const PLACES = 24;
export type Label = {
	key: string;
	/** It is written only while the one with this key is not, at that of its places which is nearest to the middle of the pane. */
	unless?: string;
	text: string;
	/** Of the record, where it is one base of it. */
	position?: number;
	/** In the order in which they are tried. */
	spots: readonly Spot[];
	names: Named;
	/** What is told while the pointer is on it, where it is no single residue. */
	tells?: string;
	/** What it names is so small that a word on it would hide it. */
	isSmall?: boolean;
};
/** What a word is pressed for: a chain or some bases of the record, in this copy; or so many residues that are not the record. */
export type Named =
	| { ranges: readonly Range[]; chain?: string; isChain?: boolean }
	| { other: number; count?: number };

/** So many ends of selected runs are labelled. */
const ENDS = 8;
/** Of more modified bases than this none has a name of its own: in a tRNA there would be nothing else to read. */
const MODIFIED = 8;
/** Close up so many selected bases have a name each; of more only the ends do. */
const EVERY = 14;
/** One in so many atoms of a base is a place that its name can lead to. */
const EACH = 4;
/** Half of a tube, and of a base across. */
const TUBE = 1.05;
export const BASE = 3;

export function labelsOf(
	{
		name: record,
		residues,
		copies,
		others,
		small,
		gaps,
		hasChains,
		spanOf,
		insteadOf,
		isUnlinked,
		copyOf,
	}: ModelFile,
	sequence: string,
	ranges: readonly Range[],
	withNames: boolean,
	/** The base that the keyboard is on, in every copy or in this one. */
	cursor?: { position: number; chain?: string },
	/** It is seen from so near that single bases can be told apart. */
	isNear = false,
	/** The copy that these are selected in, where that is not all of them. */
	main?: string,
	/** Bases that something is measured to, by their residue. */
	measured: readonly number[] = [],
): readonly Label[] {
	const ends = ranges.flatMap(([from, to]) =>
		from === to ? [from] : [from, to],
	);
	const named =
		ends.length * copies.length <= ENDS
			? ends
			: [ends[0], ends[ends.length - 1]];
	const chainOf = (id: string) => (hasChains && id ? id : undefined);
	const measuredIn = (id: string) =>
		copies.flatMap((copy) =>
			copy.id === id
				? [...copy.at].flatMap(([position, residue]) =>
						measured.includes(residue) ? [position] : [],
					)
				: [],
		);
	const namedIn = (id: string) => [
		...new Set([
			...(cursor && (cursor.chain ?? id) === id ? [cursor.position] : []),
			...named,
			...(measured.length > 0 ? measuredIn(id) : []),
		]),
	];
	const baseText = (position: number) => `${sequence[position - 1]}${position}`;
	/**
	 * One copy can have another base there than the next, and that has to be seen: "G2 is A". A modified one of the same kind that has a
	 * sign of its own is written as everybody writes it, "Ψ11".
	 */
	const textIn = ({ at }: Copy, position: number) => {
		const residue = at.get(position) ?? -1;
		const { isModified, name, letter } = residues[residue] ?? {};
		if (!name) return baseText(position);
		if (insteadOf(residue) !== undefined)
			return `${baseText(position)} is ${name}`;
		if (!isModified) return baseText(position);
		const sign = signOf(name) ?? name;
		return sign !== name && letter === sequence[position - 1].replace("T", "U")
			? `${sign}${position}`
			: `${baseText(position)} is ${sign}`;
	};
	const spotsOf = (residue: number): Spot[] => {
		const { atoms } = residues[residue];
		const [trunk, middle] = [
			trunkOf(residues, residue),
			middleOf(residues[residue]),
		];
		return [
			// Outside of the helix that the base is in.
			{ at: trunk, from: middle, thick: TUBE, residue },
			{ at: middle, from: trunk, thick: BASE, residue },
			// Something may stand before both, and leave some of it to be seen.
			...atoms
				.filter((_, i) => i % EACH === 0)
				.map(({ x, y, z }): Spot => ({ at: [x, y, z], thick: 0, residue })),
		];
	};
	const keyOf = ({ id }: Copy, i: number, position: number) =>
		`${i} ${id} ${position}`;
	const baseIn =
		(copy: Copy, i: number) =>
		(position: number): Label[] => {
			const residue = copy.at.get(position);
			if (residue === undefined) return [];
			// The first and the last base of a copy have a name already, which theirs is written into.
			if (withNames && spanOf(copy).includes(position)) return [];
			return [
				{
					key: keyOf(copy, i, position),
					text: textIn(copy, position),
					position,
					spots: spotsOf(residue),
					names: { ranges: [[position, position]], chain: chainOf(copy.id) },
				},
			];
		};
	const ofBases = copies.flatMap((copy, i) =>
		namedIn(copy.id).flatMap(baseIn(copy, i)),
	);
	const modified = copies.map(({ at }) =>
		[...at].flatMap(([position, residue]) =>
			residues[residue].isModified || insteadOf(residue) ? [position] : [],
		),
	);
	const isFew = modified.flat().length <= MODIFIED;
	const ofModified = isFew
		? copies.flatMap((copy, i) =>
				modified[i]
					.filter((position) => !namedIn(copy.id).includes(position))
					.flatMap(baseIn(copy, i)),
			)
		: [];
	/** What the record has beyond an end of the copy, and the copy lacks: the strand of the record does not end here. */
	const beyond = (
		copy: Copy,
		position: number,
		way: 1 | -1,
	): Range | undefined => {
		let last = position;
		while (
			last + way >= 1 &&
			last + way <= sequence.length &&
			!isUnlinked(copy, last + way)
		)
			last += way;
		if (last === position) return undefined;
		return way > 0 ? [position + 1, last] : [last, position - 1];
	};
	const ofGaps = gaps.map(({ from, to, range, called, text }): Label => {
		const [a, b] = acrossOf(residues, from, to);
		return {
			key: `gap ${from}`,
			text: called,
			spots: [{ at: mean([a, b]), thick: 0, along: [a, b] }],
			names: { ranges: [range], chain: chainOf(copyOf(from) ?? "") },
			tells: text,
		};
	});
	// That something is missing is no mere name.
	if (!withNames) return [...ofBases, ...ofGaps];
	const namesOf = (copy: Copy) => {
		const [from, to] = spanOf(copy);
		const [has, all] = [copy.at.size, sequence.length];
		// Some that are not matched may well be there.
		const isOpen = positionsIn([[from, to]]).some((one) =>
			isUnlinked(copy, one),
		);
		return {
			names: { ranges: [[from, to]], chain: copy.id, isChain: true },
			tells: `${begun(chainText(copy.id))} · ${has < all ? `${has} of ` : ""}${all} nt of ${record}${isOpen ? " matched" : ""}`,
		} satisfies Pick<Label, "names" | "tells">;
	};
	const ofEnds = copies.flatMap((copy, i): Label[] => {
		const { id, at } = copy;
		const [first, last] = spanOf(copy).map((one) => at.get(one) as number);
		const [begin, end] = endsOf(residues, first, last);
		const both = spanOf(copy).map((position, which): Label => {
			const isNamed =
				namedIn(id).includes(position) ||
				(isFew && modified[i].includes(position));
			// Where the strand goes on in bases that nobody could link, this is no end of it.
			const isEnd = !isUnlinked(copy, position + (which === 0 ? -1 : 1));
			const lacks = beyond(copy, position, which === 0 ? -1 : 1);
			const text = [
				which === 0 && hasChains && id && `Chain ${id}`,
				isEnd && (which === 0 ? "5′" : "3′"),
				lacks && `(${rangesText([lacks])} missing)`,
				isNamed && textIn(copy, position),
			]
				.filter(Boolean)
				.join(" ");
			const residue = which === 0 ? first : last;
			return {
				key: `${i} ${id} ${which === 0 ? "5′" : "3′"}`,
				text,
				...(isNamed && { position }),
				spots: [
					{ ...(which === 0 ? begin : end), thick: TUBE, residue },
					...spotsOf(residue),
				],
				// It begins with the name of the chain, and that is what it stands for whatever is written behind it.
				...(which === 0 && hasChains
					? namesOf(copy)
					: {
							names: { ranges: [[position, position]], chain: chainOf(id) },
						}),
			};
		});
		return both.filter(({ text }) => text !== "");
	});
	/** Close up it must be known which chain this is: its name stands somewhere along it while the word at its end cannot be seen. */
	const nameOf = (
		id: string,
		end: string,
		all: readonly number[],
		names: Pick<Label, "names" | "tells">,
	): Label => {
		const every = Math.max(1, all.length / PLACES);
		return {
			key: `${end} name`,
			unless: end,
			text: begun(chainText(id)),
			...names,
			spots: all
				.filter((_, i) => Math.floor(i / every) > Math.floor((i - 1) / every))
				.map((residue) => ({
					at: trunkOf(residues, residue),
					from: middleOf(residues[residue]),
					thick: TUBE,
					residue,
				})),
		};
	};
	const ofCopies = hasChains
		? copies.map((copy, i) =>
				nameOf(
					copy.id,
					`${i} ${copy.id} 5′`,
					[...copy.at.values()],
					namesOf(copy),
				),
			)
		: [];
	const ofOthers = others.flatMap(({ id, first, length, what }): Label[] => [
		{
			key: `other ${first}`,
			text: begun(chainText(id)),
			names: { other: first, count: length },
			tells: what,
			spots: [
				{
					at: traceOf(residues[first]) ?? middleOf(residues[first]),
					from: traceOf(residues[first + 1]),
					thick: TUBE,
					residue: first,
				},
			],
		},
		nameOf(
			id,
			`other ${first}`,
			Array.from({ length }, (_, i) => first + i),
			{ names: { other: first, count: length }, tells: what },
		),
	]);
	const ofSmall = small.map((residue): Label => {
		const { name, atoms } = residues[residue];
		const middle = middleOf(residues[residue]);
		const places = atoms.map(({ x, y, z }): Vec => [x, y, z]);
		return {
			key: `small ${residue}`,
			text: name,
			isSmall: true,
			names: { other: residue },
			// Nothing is seen in the middle of a ring, but one of its atoms is.
			spots: [middle, ...places.slice(0, 3)].map((at) => ({
				at: middle,
				seen: at,
				thick:
					1 + Math.max(...places.map((place) => length(less(place, middle)))),
				residue,
			})),
		};
	});
	const all = positionsIn(ranges);
	const isEach = isNear && all.length <= EVERY;
	const ofEach = copies.flatMap((copy, i) =>
		isEach && (main ?? copy.id) === copy.id
			? all
					.filter(
						(position) =>
							!namedIn(copy.id).includes(position) &&
							!ofModified.some(({ key }) => key === keyOf(copy, i, position)),
					)
					.flatMap(baseIn(copy, i))
			: [],
	);
	return [
		...ofBases,
		...ofEnds,
		...ofGaps,
		// That a base is another one than it seems is as little a mere name as that it is missing.
		...ofModified,
		...ofCopies,
		...ofOthers,
		...ofSmall,
		...ofEach,
	];
}
/** From where a chain is broken off to where it goes on. */
export const acrossOf = (
	residues: ModelFile["residues"],
	from: number,
	to: number,
): readonly [Vec, Vec] => [
	endsOf(residues, from, from)[1].at,
	endsOf(residues, to, to)[0].at,
];

type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
/** Which way a word leads, in eighths of a turn from the free side, and how long its line is, in pixels. */
export type Way = { direction: number; tick: number };
export type Wanted = {
	key: string;
	text: string;
	at: Point;
	/** The word leads away from here; from the middle of the pane where it is none. */
	from?: Point;
	/** What it names reaches so far from there, in pixels. */
	away: number;
	/** It stands beside it, also where there is room on it. */
	isBeside?: boolean;
	/** A line that it is not written over. */
	clearOf?: { from: Point; to: Point };
	/** The way that it had: it keeps it for as long as there is room. */
	way?: Way;
};
export type Written<T> = T &
	Point & { way?: Way; line?: readonly [Point, Point] };

const LETTER = 7;
const LINE = 15;
const wideOf = (text: string) => text.length * LETTER;
/** So much is free at either end of the line. */
const FREE = 2;
/** Whether a point is on a word, with a little more room above and below than the letters take. */
export const isOnWord = ({ x, y, text }: Point & { text: string }, at: Point) =>
	Math.abs(at.x - x) <= wideOf(text) / 2 + 2 &&
	Math.abs(at.y - y) <= LINE / 2 + 1;
/** Whether a point is on a line, and not on what is at its ends. */
export const isOnLine = (at: Point, a: Point, b: Point) => {
	const long = Math.hypot(b.x - a.x, b.y - a.y);
	if (long === 0) return false;
	const [right, down] = [(b.x - a.x) / long, (b.y - a.y) / long];
	const along = (at.x - a.x) * right + (at.y - a.y) * down;
	const beside = Math.abs((at.y - a.y) * right - (at.x - a.x) * down);
	return beside <= NEAR_LINE && along > AT_ENDS && along < long - AT_ENDS;
};
const NEAR_LINE = 4;
const AT_ENDS = 10;
/** Whether a word would lie on a circle, or in it. */
export const isInCircle = (box: Box, at: Point, radius: number) =>
	Math.hypot(
		Math.max(box.x - at.x, 0, at.x - box.x - box.width),
		Math.max(box.y - at.y, 0, at.y - box.y - box.height),
	) <
	radius + 2;
const DIRECTIONS = [0, 1, -1, 2, -2, 3, -3, 4];
const TICKS = [7, 20, 34];
/** In this order, where there is nothing else to choose by. */
const WAYS: readonly Way[] = TICKS.flatMap((tick) =>
	DIRECTIONS.map((direction) => ({ direction, tick })),
);
export const isOver = (a: Box, b: Box) =>
	a.x < b.x + b.width &&
	b.x < a.x + a.width &&
	a.y < b.y + b.height &&
	b.y < a.y + a.height;
/** The room that a word takes with its middle here. */
export const boxOf = ({ x, y }: Point, text: string): Box => ({
	x: x - wideOf(text) / 2,
	y: y - LINE / 2,
	width: wideOf(text),
	height: LINE,
});

/** So much of a line is seen on either side of its length, or that stands beside it. */
const SEEN_LINE = 16;
/** Where on a line its length can stand: in the middle first. */
const ALONG = [0.5, 0.36, 0.64, 0.24, 0.76];
/** And beside it: on the one side or the other, or a little further away. */
const BESIDE = [1, -1, 2, -2];
/** Where the length of a line is written: on it, or beside a short one, and not over another length; nowhere if there is no room. */
export function boxOnLine(
	a: Point,
	b: Point,
	text: string,
	taken: readonly Box[],
	/** Not every place will do. */
	willDo: (box: Box) => boolean = () => true,
): Box | undefined {
	const [right, down] = [b.x - a.x, b.y - a.y];
	const long = Math.hypot(right, down);
	const on = (share: number, x = 0, y = 0) =>
		boxOf({ x: a.x + right * share + x, y: a.y + down * share + y }, text);
	const { width, height } = on(0);
	// Of the line so much lies under the word.
	const under = Math.min(
		width / Math.max(Math.abs(right / long), 1e-6),
		height / Math.max(Math.abs(down / long), 1e-6),
	);
	const [x, y] = long > 0 ? [-down / long, right / long] : [0, -1];
	const away = Math.abs(x) * (width / 2) + Math.abs(y) * (height / 2) + 3;
	const boxes =
		long > under + 2 * SEEN_LINE
			? ALONG.map((share) => on(share))
			: BESIDE.map((side) => on(0.5, x * away * side, y * away * side));
	return boxes.find(
		(box) => willDo(box) && !taken.some((other) => isOver(other, box)),
	);
}
export const isSameBox = (a: Box, b: Box) =>
	a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
/** The least box around two. */
export function boxAround(one: Box, other: Box): Box {
	const x = Math.min(one.x, other.x);
	const y = Math.min(one.y, other.y);
	return {
		x,
		y,
		width: Math.max(one.x + one.width, other.x + other.width) - x,
		height: Math.max(one.y + one.height, other.y + other.height) - y,
	};
}

/** Whether a line goes through a box. */
const isAcross = (
	{ x, y, width, height }: Box,
	{ from, to }: { from: Point; to: Point },
) =>
	Array.from({ length: 33 }, (_, i) => i / 32).some((part) => {
		const right = from.x + (to.x - from.x) * part;
		const down = from.y + (to.y - from.y) * part;
		return right > x && right < x + width && down > y && down < y + height;
	});
/** A word that lies on its own line is worse than any other. */
const ACROSS = 3;
/** The line of one word that another one lies on seems to begin there, and to lead from that. */
const HIDDEN = 0.6;
/** What a way costs that is not the first one: a word that covers half of itself in the model is worth as much. */
const costOf = ({ direction, tick }: Way) =>
	0.04 * Math.abs(direction) + 0.15 * TICKS.indexOf(tick);

/**
 * Those that come first have the first choice. One without a free place in the pane is left out. `coveredIn` tells how much of a box
 * the model fills: with it a word goes where the ground is.
 */
export function placedLabels<T extends Wanted>(
	wanted: readonly T[],
	size: Size | undefined,
	coveredIn?: (box: Box) => number,
	/** Something else stands here. */
	kept: readonly Box[] = [],
): readonly Written<T>[] {
	if (!size) return [];
	const out: Written<T>[] = [];
	const isFree = ({ x, y }: Point, text: string) =>
		x > wideOf(text) / 2 &&
		x < size.width - wideOf(text) / 2 &&
		y > LINE / 2 &&
		y < size.height - LINE / 2 &&
		!kept.some((other) => isOver(boxOf({ x, y }, text), other)) &&
		out.every(
			(other) =>
				Math.abs(other.y - y) >= LINE ||
				Math.abs(other.x - x) >= (wideOf(other.text) + wideOf(text)) / 2 + 4,
		);
	for (const one of wanted) {
		const { text, at, from, away, isBeside, clearOf } = one;
		if (at.x < 0 || at.y < 0 || at.x > size.width || at.y > size.height)
			continue;
		const [width, height] = [wideOf(text), LINE];
		// It has room on what it names.
		if (!isBeside && away * 2 > width + 8 && away * 2 > height + 4) {
			if (isFree(at, text)) out.push({ ...one, ...at });
			continue;
		}
		const leads =
			from && Math.hypot(at.x - from.x, at.y - from.y) > 1
				? from
				: { x: size.width / 2, y: size.height / 2 };
		const outward = Math.atan2(at.y - leads.y, at.x - leads.x);
		const placeAt = (way: Way): Written<T> | undefined => {
			const angle = outward + (way.direction * Math.PI) / 4;
			const [right, down] = [Math.cos(angle), Math.sin(angle)];
			const on = (far: number) => ({
				x: at.x + right * far,
				y: at.y + down * far,
			});
			const end = away + FREE + way.tick;
			// So far it is from the middle of the word to its edge in this direction.
			const half = Math.min(
				(width / 2 + FREE) / Math.max(Math.abs(right), 1e-6),
				height / 2 / Math.max(Math.abs(down), 1e-6),
			);
			const place = on(end + half);
			return isFree(place, text)
				? // From the thing itself: a line that began beside it would lead to whatever is next to it.
					{ ...one, ...place, way, line: [at, on(end)] }
				: undefined;
		};
		const costAt = ({ x, y, line }: Written<T>) => {
			const box = boxOf({ x, y }, text);
			const isHidden = out.some(
				(other) =>
					(line &&
						isAcross(boxOf(other, other.text), {
							from: line[0],
							to: line[1],
						})) ||
					(other.line &&
						isAcross(box, { from: other.line[0], to: other.line[1] })),
			);
			return (
				(clearOf && isAcross(box, clearOf) ? ACROSS : 0) +
				(isHidden ? HIDDEN : 0)
			);
		};
		let best: Written<T> | undefined = one.way && placeAt(one.way);
		if (best && costAt(best) >= ACROSS) best = undefined;
		let least = best ? 0 : Number.POSITIVE_INFINITY;
		for (const way of WAYS) {
			if (costOf(way) >= least) continue;
			const place = placeAt(way);
			if (!place) continue;
			const cost =
				costOf(way) + costAt(place) + (coveredIn?.(boxOf(place, text)) ?? 0);
			if (cost < least) [best, least] = [place, cost];
		}
		if (best) out.push(best);
	}
	return out;
}
