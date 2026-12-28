// The lines of pseudoknots and kissing loops over a planar drawing, without a page: that each can be followed.
import { expect, test } from "@playwright/test";
import {
	betweenBases,
	type Curve,
	drawnOf,
	pointOn,
} from "../src/viewers/structure/crossing";
import { RECORDS } from "../src/viewers/structure/dev/records";
import {
	elementsOf,
	pairsOf,
	type SecondaryStructure,
} from "../src/viewers/structure/elements";
import { layoutOf, type Point } from "../src/viewers/structure/layout";
import { sizeOf, wordsAt } from "../src/viewers/structure/names";
import { RADIUS } from "../src/viewers/structure/view";

const made = (dotBracket: string): SecondaryStructure => ({
	sequence: "N".repeat(dotBracket.length),
	pairs: pairsOf(dotBracket),
});
const KNOTS: Record<string, SecondaryStructure> = {
	pseudoknot: RECORDS.pseudoknot,
	kissing: RECORDS.kissing,
	// A loop that pairs with the 3′ end, and one with a base far behind another stem.
	"with the 3′ end": made("..((((((.[[[[[..))))))....]]]]].."),
	"over another stem": made(
		"((((...[[[[...))))..(((((....)))))...]]]]..((((.....))))",
	),
};
const STEPS = 60;
const pointsOf = (curve: Curve): Point[] =>
	Array.from({ length: STEPS + 1 }, (_, i) => pointOn(curve, i / STEPS));
const meet = (a: Point, b: Point, c: Point, d: Point) => {
	const side = (p: Point, q: Point, r: Point) =>
		(q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
	return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};

for (const [name, structure] of Object.entries(KNOTS)) {
	const elements = elementsOf(structure);
	const drawn = drawnOf(elements, layoutOf(elements));
	const helices = elements.list.flatMap((element, index) =>
		element.kind === "pseudoknot"
			? [{ element, lines: drawn.lines[index] }]
			: [],
	);

	test(`${name}: a line passes over no base but its own two and, as it leaves them, those beside them`, () => {
		expect(helices.length).toBeGreaterThan(0);
		const passed = helices.flatMap(({ element, lines }) =>
			lines.flatMap((line, k) =>
				drawn.bases.flatMap(({ x, y }, i) =>
					element.pairs[k].every((own) => Math.abs(own - i - 1) > 2) &&
					pointsOf(line).some(
						(at) => Math.hypot(at.x - x, at.y - y) < RADIUS - 0.05,
					)
						? [`${element.pairs[k].join("–")} over ${i + 1}`]
						: [],
				),
			),
		);
		expect(passed).toEqual([]);
	});

	test(`${name}: the lines of one helix go side by side and never across each other`, () => {
		for (const { lines } of helices)
			lines.slice(1).forEach((line, k) => {
				const [a, b] = [pointsOf(lines[k]), pointsOf(line)];
				for (let i = 1; i <= STEPS; i++)
					for (let j = 1; j <= STEPS; j++)
						expect(meet(a[i - 1], a[i], b[j - 1], b[j])).toBe(false);
				// In the middle they are far enough apart to be told from each other.
				const middle = a[STEPS / 2];
				const nearest = Math.min(
					...b.map(({ x, y }) => Math.hypot(x - middle.x, y - middle.y)),
				);
				expect(nearest).toBeGreaterThan(0.28);
			});
	});

	test(`${name}: all of every line is in the box that is fitted to a pane`, () => {
		const { x, y, width, height } = drawn.box;
		for (const { lines } of helices)
			for (const at of lines.flatMap(pointsOf)) {
				expect(at.x).toBeGreaterThan(x - 0.05);
				expect(at.x).toBeLessThan(x + width + 0.05);
				expect(at.y).toBeGreaterThan(y - 0.05);
				expect(at.y).toBeLessThan(y + height + 0.05);
			}
	});

	test(`${name}: no name and no number lies on a line`, () => {
		for (const unit of [8, 14, 20, 30]) {
			const words = wordsAt(drawn, unit, true);
			expect(words.map(({ text }) => text)).toContain("Pseudoknot 1");
			for (const { key, text, at } of words) {
				const { width, height } = sizeOf(key, text);
				const isOn = helices.some(({ lines }) =>
					lines
						.flatMap(pointsOf)
						.some(
							(point) =>
								Math.abs(point.x * unit - at.x) < width / 2 &&
								Math.abs(point.y * unit - at.y) < height / 2,
						),
				);
				expect(isOn, `${text} at ${unit}`).toBe(false);
			}
		}
	});

	test(`${name}: what lights up of a line begins and ends at the edges of its bases`, () => {
		for (const { element, lines } of helices)
			lines.forEach((line, k) => {
				const points = betweenBases(line);
				element.pairs[k].forEach((position, end) => {
					const base = drawn.bases[position - 1];
					const at = points[end * (points.length - 1)];
					const away = Math.hypot(at.x - base.x, at.y - base.y) - RADIUS;
					expect(away).toBeGreaterThanOrEqual(0);
					expect(away).toBeLessThan(0.1);
				});
			});
	});
}

test("the lines of a short pseudoknot pass over no base at all", () => {
	const elements = elementsOf(RECORDS.pseudoknot);
	const { bases, lines } = drawnOf(elements, layoutOf(elements));
	const passed = elements.list.flatMap((element, index) =>
		element.kind === "pseudoknot"
			? lines[index].flatMap((line, k) =>
					bases.flatMap(({ x, y }, i) =>
						!element.pairs[k].includes(i + 1) &&
						pointsOf(line).some(
							(at) => Math.hypot(at.x - x, at.y - y) < RADIUS - 0.05,
						)
							? [i + 1]
							: [],
					),
				)
			: [],
	);
	expect(passed).toEqual([]);
});

test("in pseudoknots made by chance the lines of a helix are seldom hard to tell apart", () => {
	let state = 5;
	const between = (from: number, to: number) => {
		state = (state * 48271) % 2147483647;
		return from + Math.floor((state / 2147483647) * (to - from + 1));
	};
	const dots = (least: number, most: number) =>
		".".repeat(between(least, most));
	const hairpin = (loop: string) => {
		const pairs = between(3, 7);
		return "(".repeat(pairs) + loop + ")".repeat(pairs);
	};
	let near = 0;
	let across = 0;
	const all = 100;
	for (let n = 0; n < all; n++) {
		const pairs = between(3, 6);
		const [opens, closes] = ["[".repeat(pairs), "]".repeat(pairs)];
		const first = hairpin(dots(2, 5) + opens + dots(2, 5));
		const middle =
			n % 2 ? dots(0, 3) + hairpin(dots(4, 8)) + dots(0, 3) : dots(1, 8);
		const elements = elementsOf(
			made(
				n % 4 < 2
					? dots(0, 5) + first + middle + closes + dots(0, 5)
					: `(((..${first}${middle}${hairpin(dots(2, 5) + closes + dots(2, 5))}.)))`,
			),
		);
		const { lines } = drawnOf(elements, layoutOf(elements));
		let gap = Infinity;
		let isAcross = false;
		for (const helix of lines)
			helix.slice(1).forEach((line, k) => {
				const [a, b] = [pointsOf(helix[k]), pointsOf(line)];
				for (let i = 1; i <= STEPS; i++)
					for (let j = 1; j <= STEPS; j++)
						if (meet(a[i - 1], a[i], b[j - 1], b[j])) isAcross = true;
				// Near their ends all lines are as near to each other as the bases are.
				for (const from of a.slice(STEPS / 6, (STEPS * 5) / 6 + 1))
					for (const to of b)
						gap = Math.min(gap, Math.hypot(from.x - to.x, from.y - to.y));
			});
		if (gap < 0.3) near++;
		if (isAcross) across++;
	}
	expect(near).toBeLessThan(all * 0.2);
	expect(across).toBeLessThan(all * 0.12);
});
