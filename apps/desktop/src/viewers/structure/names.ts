// The words around a drawing of a secondary structure: its ends, a number every ten positions, and the names of its stems and loops
// (docs/design/workspace-interaction.md, section 13); and how large the drawing can be so that they fit around it.
import { heightAt, isThrough, shareAt } from "./arcs";
import type { Box } from "./cells";
import { type Curve, type Drawn, pointOn } from "./crossing";
import type { Layout, Point } from "./layout";
import {
	fitted,
	type Margins,
	radiusAt,
	type Size,
	toPane,
	type View,
} from "./view";
import { BESIDE, meets, type Placed, placed, type Word } from "./words";

const MARGIN = 28;
/** Where along an arc its name can stand. */
const ALONG = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.19, 0.81];

/** What a word is: the end of the chain or the number at this position, or the name of this part of the layout. */
type Key = `end ${number}` | `number ${number}` | `part ${number}`;
export type Name = Placed<Key> & {
	/** A line leads from here to it. */
	leads?: Point;
};
/** How much room a word takes, in pixels, whatever the size of the drawing. */
export const sizeOf = (key: Key, text: string) =>
	key.startsWith("part")
		? { width: text.length * 6.1 + 6, height: 16 }
		: { width: text.length * 7 + 4, height: 13 };
/** Every ten positions, or less often where that would be too close to read. */
const stepAt = (unit: number) =>
	[10, 20, 50, 100, 200].find((step) => step * unit >= 30) ?? 500;

type Named = Layout & Partial<Pick<Drawn, "lines" | "isLine">>;

const scaled = ({ x, y }: Point, unit: number) => ({
	x: x * unit,
	y: y * unit,
});
/**
 * The name of the stem or pseudoknot whose arcs these are, the widest first: beside that one at the first of these shares of its length
 * where there is room, close to it, since elsewhere another arc is nearer; else over the middle of its own arcs.
 */
function overArcs(
	{ lines = [], parts }: Named,
	index: number,
	unit: number,
	shares: readonly number[],
	/** Only here. */
	isHere: (at: Point) => boolean = () => true,
	/** Whether it may cover its arcs where they are this wide together, in pixels. */
	covers: (wide: number) => boolean = () => true,
): Word<Key> | undefined {
	const curves = lines[index];
	const [outer, inner] = [curves[0], curves[curves.length - 1]];
	/** The widest arc of each part. */
	const arches = lines.map(([one]) => one);
	/** Under the same arcs of other parts as this place on its own. */
	const isUnderSame = (from: Point) => {
		const isUnder = (arch: Curve | undefined, { x, y }: Point) =>
			arch !== undefined && -y / unit < heightAt(arch, x / unit);
		return (at: Point) =>
			isHere(at) &&
			arches.every(
				(arch, other) =>
					other === index || isUnder(arch, at) === isUnder(arch, from),
			);
	};
	const [first, ...also] = shares.map((share) => {
		const [a, b, from] = [share - 0.01, share + 0.01, share].map((one) =>
			scaled(pointOn(outer, one), unit),
		);
		return {
			from,
			towards: Math.atan2(a.x - b.x, b.y - a.y),
			isClear: isUnderSame(from),
		};
	});
	if (!first) return undefined;
	const text = parts[index].element.name;
	const key = `part ${index}` as const;
	const size = sizeOf(key, text);
	const isWide = (outer[3].x - outer[0].x) * unit > 1.5 * size.width;
	return {
		key,
		text,
		...size,
		near: 4,
		far: 8,
		spread: Math.PI / 6,
		...first,
		also,
		over: isWide
			? shares.flatMap((share) => {
					const a = scaled(pointOn(outer, share), unit);
					// Straight across: on the inner arc at the same height, or under the top.
					const at =
						Math.abs(share - 0.5) < 0.2 ? share : shareAt(inner, -a.y / unit);
					if (at === undefined) return [];
					const b = scaled(
						pointOn(inner, share > 0.5 && at < 0.5 ? 1 - at : at),
						unit,
					);
					const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
					return isHere(middle) && covers(Math.abs(a.x - b.x)) ? [middle] : [];
				})
			: [],
	};
}

/** The ends, the numbers and the names, at this size of the drawing. */
export function wordsAt(
	layout: Named,
	unit: number,
	withNames: boolean,
): Name[] {
	const bases = layout.bases.map(({ x, y }) => ({ x: x * unit, y: y * unit }));
	const radius = radiusAt(unit, layout.isLine);
	const atBase = (
		position: number,
		text: string,
		kind: "end" | "number",
	): Word<Key> => {
		const { x, y } = layout.outward[position - 1];
		return {
			key: `${kind} ${position}`,
			text,
			...sizeOf(`${kind} ${position}`, text),
			from: bases[position - 1],
			towards: Math.atan2(y, x),
			near: radius + 8,
			far: radius + 20,
		};
	};
	const last = bases.length;
	const step = stepAt(unit);
	const names = layout.parts
		.map((part, index) => ({ ...part, index }))
		.filter(
			({ element }) =>
				element.ranges.length > 0 &&
				// 5′ and 3′ stand there already.
				element.kind !== "fivePrimeEnd" &&
				element.kind !== "threePrimeEnd",
		)
		.flatMap(({ element, label, stands, index }): Word<Key> | [] => {
			if (layout.isLine && layout.lines?.[index].length)
				return overArcs(layout, index, unit, ALONG) ?? [];
			const own = new Set(
				element.ranges.flatMap(([from, to]) =>
					Array.from({ length: to - from + 1 }, (_, i) => from + i),
				),
			);
			const points = [...own].map((position) => bases[position - 1]);
			const from = stands
				? { x: stands.x * unit, y: stands.y * unit }
				: {
						x: points.reduce((sum, { x }) => sum + x, 0) / points.length,
						y: points.reduce((sum, { y }) => sum + y, 0) / points.length,
					};
			const lines = layout.lines?.[index] ?? [];
			// What is drawn as lines has its name at them, wherever they go.
			if (lines.length > 0) {
				const awayFrom = ({ x, y }: Point) =>
					Math.hypot(x - from.x, y - from.y);
				const [outer, inner] = [lines[0], lines[lines.length - 1]];
				const at = [outer, inner]
					.map((line) => pointOn(line, 0.5))
					.map(({ x, y }) => ({ x: x * unit, y: y * unit }))
					.reduce((a, b) => (awayFrom(b) > awayFrom(a) ? b : a));
				return {
					key: `part ${index}`,
					text: element.name,
					...sizeOf(`part ${index}`, element.name),
					near: 4,
					from: at,
					towards: Math.atan2(at.y - from.y, at.x - from.x),
					far: 2 * unit + 90,
				};
			}
			if (layout.isLine)
				return {
					key: `part ${index}`,
					text: element.name,
					...sizeOf(`part ${index}`, element.name),
					from,
					// Straight under its bases, below the numbers: beside them it would be read as the name of the next loop.
					towards: Math.PI / 2,
					spread: 0,
					near: radius + 9,
					far: radius + 60,
				};
			// The pairs that close a loop are its rim too.
			if ("closing" in element)
				for (const pair of element.closing)
					for (const one of pair) own.add(one);
			// Further from all of them than this it could not be nearest to one of its own.
			const reach = Math.max(
				...[...own].map((position) => {
					const { x, y } = bases[position - 1];
					return Math.hypot(x - from.x, y - from.y);
				}),
			);
			return {
				key: `part ${index}`,
				text: element.name,
				...sizeOf(`part ${index}`, element.name),
				from,
				towards: Math.atan2(label.y * unit - from.y, label.x * unit - from.x),
				near: element.kind === "multiloop" ? 0 : radius + 9,
				far: Math.min(2 * unit + 90, 1.5 * (reach + radius + BESIDE)),
				isOwn: (position) => own.has(position),
				area: index,
			};
		})
		// The names of the stems have the least room; of those over a line the largest arcs are seen first.
		.sort((a, b) => {
			// Over a line a pseudoknot is what one looks for first.
			const rankOf = ({ text }: Word<Key>) =>
				text.startsWith("Stem")
					? 1
					: layout.isLine && text.startsWith("Pseudoknot")
						? 2
						: 0;
			return (
				rankOf(b) - rankOf(a) ||
				(layout.isLine && rankOf(a) ? a.from.y - b.from.y : 0)
			);
		});
	const arcs = layout.isLine ? (layout.lines ?? []).flat() : [];
	const all = placed<Key>(
		[
			...(last > 0 ? [atBase(1, "5′", "end")] : []),
			...(last > 1 ? [atBase(last, "3′", "end")] : []),
			...Array.from({ length: Math.floor(last / step) }, (_, i) =>
				atBase((i + 1) * step, `${(i + 1) * step}`, "number"),
			),
			...(withNames ? names : []),
		],
		bases,
		radius,
		// Under arcs there are only arcs to be told apart, and they are asked.
		layout.isLine
			? []
			: layout.parts.map(({ outlines }) =>
					outlines.map((points) =>
						points.map(({ x, y }) => ({ x: x * unit, y: y * unit })),
					),
				),
		layout.isLine
			? (box) => isOnArc(arcs, box, unit)
			: layout.lines?.flat().flatMap((line) => {
					const [a, b, c, d] = line.map(({ x, y }) => ({
						x: x * unit,
						y: y * unit,
					}));
					const length =
						Math.hypot(b.x - a.x, b.y - a.y) +
						Math.hypot(c.x - b.x, c.y - b.y) +
						Math.hypot(d.x - c.x, d.y - c.y);
					const steps = Math.ceil(length / 8);
					return Array.from({ length: steps + 1 }, (_, i) => {
						const { x, y } = pointOn(line, i / steps);
						return { x: x * unit, y: y * unit };
					});
				}),
	);
	if (!layout.isLine) return all;
	// From a loop to its name under the line, where nothing else is written between them.
	return all.map((name) => {
		const [kind, value] = name.key.split(" ");
		const { at } = name;
		const part = layout.parts[Number(value)];
		if (kind !== "part" || at.y < 0 || !part.stands) return name;
		const isFree = all.every((other) => {
			const { width, height } = sizeOf(other.key, other.text);
			return (
				other === name ||
				Math.abs(other.at.x - at.x) > width / 2 + 2 ||
				other.at.y < 0 ||
				other.at.y - height / 2 > at.y
			);
		});
		return isFree ? { ...name, leads: { x: at.x, y: radius + 2 } } : name;
	});
}

/** How far apart the places are that are tried for a name in a pane, in pixels. */
const APART = 28;
const boxOf = ({ key, text, at }: Name): Box => {
	const { width, height } = sizeOf(key, text);
	return { x: at.x - width / 2, y: at.y - height / 2, width, height };
};
/**
 * The words that are wholly in the pane: of "Hairpin loop 19" that is cut nobody can tell that it is not "Hairpin loop 1". Of an arc
 * diagram the arcs go far above the pane: a stem or pseudoknot whose name is there is named where its arcs come into it.
 */
export function wordsIn(
	layout: Named,
	words: readonly Name[],
	view: View,
	size: Size,
	/** These parts are named even where there was no room for them. */
	asked: readonly number[] = [],
	/** Something else is here, in pixels of the pane. */
	but?: Box,
): readonly Name[] {
	const { unit } = view;
	const origin = toPane(view, size, { x: 0, y: 0 });
	const isIn = (box: Box) =>
		box.x + origin.x >= 0 &&
		box.y + origin.y >= 0 &&
		box.x + box.width + origin.x <= size.width &&
		box.y + box.height + origin.y <= size.height &&
		!(but && meets({ ...box, x: box.x + origin.x, y: box.y + origin.y }, but));
	const seen = words.filter((word) => isIn(boxOf(word)));
	if (!layout.isLine) return seen;
	const pane: Box = {
		x: -origin.x / unit,
		y: -origin.y / unit,
		width: size.width / unit,
		height: size.height / unit,
	};
	const named = new Set(seen.map(({ key }) => key));
	const isAsked = (index: number) => asked.includes(index);
	const lost = [
		...asked.map((index): Key => `part ${index}`),
		...words.map(({ key }) => key),
	].filter((key, at, all) => !named.has(key) && all.indexOf(key) === at);
	const { lines = [] } = layout;
	const missing = lost
		.filter((key) => key.startsWith("part"))
		.map((key) => Number(key.slice(5)))
		.filter((index) => lines[index].some((line) => isThrough(line, pane)));
	if (missing.length === 0) return seen;
	const across = lines.flat().filter((line) => isThrough(line, pane));
	const near = layout.bases.filter(
		({ x, y }) =>
			x > pane.x - 9 &&
			x < pane.x + pane.width + 9 &&
			y > pane.y - 9 &&
			y < pane.y + pane.height + 9,
	);
	const more = placed<Key>(
		missing.flatMap((index) => {
			const [outer] = lines[index];
			const top = Math.min(-pane.y, -0.75 * outer[1].y);
			const shares = Array.from(
				{ length: Math.max(0, Math.floor((top * unit - 40) / APART) + 1) },
				(_, i) => shareAt(outer, top - (12 + i * APART) / unit),
			).flatMap((share) => (share === undefined ? [] : [share, 1 - share]));
			const { width, height } = sizeOf(
				`part ${index}`,
				layout.parts[index].element.name,
			);
			const isHere = ({ x, y }: Point) =>
				isIn({ x: x - width / 2, y: y - height / 2, width, height });
			const word = overArcs(
				layout,
				index,
				unit,
				shares.filter((share) => isHere(scaled(pointOn(outer, share), unit))),
				isHere,
				(wide) => isAsked(index) || wide > 0.8 * width,
			);
			return word ?? [];
		}),
		near.map((one) => scaled(one, unit)),
		radiusAt(unit, true),
		[],
		(box) => isOnArc(across, box, unit),
		seen.map(boxOf),
	);
	return [...seen, ...more];
}

/** There can be thousands of arcs that are thousands of pixels long: so they are asked, and not gone along. */
function isOnArc(arcs: readonly Curve[], box: Box, unit: number): boolean {
	const near = {
		x: (box.x - 2) / unit,
		y: (box.y - 2) / unit,
		width: (box.width + 4) / unit,
		height: (box.height + 4) / unit,
	};
	return arcs.some((arc) => isThrough(arc, near));
}

/** All of it with its words, as large as that can be. */
export function fittedWith(
	layout: Named,
	size: Size,
	withNames: boolean,
): View {
	const { box } = layout;
	const margins: Margins = {
		left: MARGIN,
		right: MARGIN,
		top: MARGIN,
		bottom: MARGIN,
	};
	let view = fitted(layout, size, margins);
	// The words keep their size, so how far they reach out depends on that of the drawing.
	for (let i = 0; i < 6; i++) {
		let isIn = true;
		const makesRoom = (side: keyof Margins, reach: number) => {
			if (reach + 8 <= margins[side]) return;
			margins[side] = reach + 8;
			isIn = false;
		};
		const { unit } = view;
		for (const { text, key, at } of wordsAt(layout, unit, withNames)) {
			const { width, height } = sizeOf(key, text);
			const wide = width / 2;
			const high = height / 2;
			makesRoom("left", box.x * unit - at.x + wide);
			makesRoom("right", at.x + wide - (box.x + box.width) * unit);
			makesRoom("top", box.y * unit - at.y + high);
			makesRoom("bottom", at.y + high - (box.y + box.height) * unit);
		}
		if (isIn) break;
		view = fitted(layout, size, margins);
	}
	return view;
}
