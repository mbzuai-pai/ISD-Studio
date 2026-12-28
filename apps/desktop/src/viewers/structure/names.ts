// The words around a planar drawing: its ends, a number every ten positions, and the names of its stems and loops
// (docs/design/workspace-interaction.md, section 13); and how large the drawing can be so that they fit around it.
import { type Drawn, pointOn } from "./crossing";
import type { Layout, Point } from "./layout";
import { fitted, type Margins, RADIUS, type Size, type View } from "./view";
import { BESIDE, type Placed, placed, type Word } from "./words";

const MARGIN = 28;

/** What a word is: the end of the chain or the number at this position, or the name of this part of the layout. */
type Key = `end ${number}` | `number ${number}` | `part ${number}`;
export type Name = Placed<Key>;
/** How much room a word takes, in pixels, whatever the size of the drawing. */
export const sizeOf = (key: Key, text: string) =>
	key.startsWith("part")
		? { width: text.length * 6.7 + 6, height: 16 }
		: { width: text.length * 7 + 4, height: 13 };
/** Every ten positions, or less often where that would be too close to read. */
const stepAt = (unit: number) =>
	[10, 20, 50, 100, 200].find((step) => step * unit >= 30) ?? 500;

type Named = Layout & Partial<Pick<Drawn, "lines">>;

/** The ends, the numbers and the names, at this size of the drawing. */
export function wordsAt(
	layout: Named,
	unit: number,
	withNames: boolean,
): Name[] {
	const bases = layout.bases.map(({ x, y }) => ({ x: x * unit, y: y * unit }));
	const radius = RADIUS * unit;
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
		.filter(({ element }) => element.ranges.length > 0)
		.map(({ element, label, index }): Word<Key> => {
			const own = new Set(
				element.ranges.flatMap(([from, to]) =>
					Array.from({ length: to - from + 1 }, (_, i) => from + i),
				),
			);
			const points = [...own].map((position) => bases[position - 1]);
			const from = {
				x: points.reduce((sum, { x }) => sum + x, 0) / points.length,
				y: points.reduce((sum, { y }) => sum + y, 0) / points.length,
			};
			const lines = layout.lines?.[index] ?? [];
			// A pseudoknot is its lines: its name stands at them, wherever they go.
			if (lines.length > 0) {
				const awayFrom = ({ x, y }: Point) =>
					Math.hypot(x - from.x, y - from.y);
				const at = [lines[0], lines[lines.length - 1]]
					.map((line) => pointOn(line, 0.5))
					.map(({ x, y }) => ({ x: x * unit, y: y * unit }))
					.reduce((a, b) => (awayFrom(b) > awayFrom(a) ? b : a));
				return {
					key: `part ${index}`,
					text: element.name,
					...sizeOf(`part ${index}`, element.name),
					from: at,
					towards: Math.atan2(at.y - from.y, at.x - from.x),
					near: 4,
					far: 2 * unit + 90,
				};
			}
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
		// The names of the stems have the least room.
		.sort((a, b) => +b.text.startsWith("Stem") - +a.text.startsWith("Stem"));
	return placed<Key>(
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
		layout.parts.map(({ outlines }) =>
			outlines.map((points) =>
				points.map(({ x, y }) => ({ x: x * unit, y: y * unit })),
			),
		),
		layout.lines?.flat().flatMap((line) => {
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
