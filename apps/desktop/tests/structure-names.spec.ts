// The ends, numbers and names around a planar drawing (docs/design/workspace-interaction.md, section 13), without a page.
import { expect, test } from "@playwright/test";
import { built, RECORDS } from "../src/viewers/structure/dev/records";
import { elementsOf } from "../src/viewers/structure/elements";
import { layoutOf } from "../src/viewers/structure/layout";
import {
	fittedWith,
	type Name,
	sizeOf,
	wordsAt,
} from "../src/viewers/structure/names";
import { RADIUS } from "../src/viewers/structure/view";
import { placed } from "../src/viewers/structure/words";

const boxOf = ({ key, text, at }: Name) => {
	const { width, height } = sizeOf(key, text);
	return {
		left: at.x - width / 2,
		right: at.x + width / 2,
		top: at.y - height / 2,
		bottom: at.y + height / 2,
	};
};

for (const [name, record] of Object.entries(RECORDS)) {
	if (!record.sequence) continue;
	const layout = layoutOf(elementsOf(record));

	test(`${name}: no word lies on a base or on another word, and each name is nearest to its own part`, () => {
		for (const unit of [2, 9, 16, 30]) {
			const words = wordsAt(layout, unit, true);
			const boxes = words.map(boxOf);
			const wrong: string[] = [];
			boxes.forEach((a, i) => {
				for (const b of boxes.slice(i + 1))
					if (
						a.left < b.right &&
						b.left < a.right &&
						a.top < b.bottom &&
						b.top < a.bottom
					)
						wrong.push(`${words[i].text} lies on another word at ${unit}`);
				let nearest = 0;
				let least = Number.POSITIVE_INFINITY;
				layout.bases.forEach(({ x, y }, index) => {
					const away = Math.hypot(
						Math.max(a.left - x * unit, 0, x * unit - a.right),
						Math.max(a.top - y * unit, 0, y * unit - a.bottom),
					);
					if (away >= least) return;
					least = away;
					nearest = index + 1;
				});
				if (least < RADIUS * unit)
					wrong.push(`${words[i].text} lies on base ${nearest} at ${unit}`);
				const [kind, value] = words[i].key.split(" ");
				if (kind !== "part") return;
				const { element } = layout.parts[Number(value)];
				const isIn =
					element.ranges.some(
						([from, to]) => from <= nearest && nearest <= to,
					) ||
					// The pairs that close a loop are its rim too.
					("closing" in element &&
						element.closing.some((pair) => pair.includes(nearest)));
				if (!isIn)
					wrong.push(`${words[i].text} stands at base ${nearest} at ${unit}`);
			});
			expect(wrong).toEqual([]);
		}
	});
}

test("every stem and loop of a small structure is named, its ends are marked once, and every tenth position is numbered", () => {
	const layout = layoutOf(elementsOf(RECORDS["tRNA-Phe"]));
	const words = wordsAt(layout, 16, true).map(({ text }) => text);
	const names = layout.parts
		.filter(({ element }) => element.ranges.length > 0)
		.map(({ element }) => element.name);
	// "3′" stands at the end of the chain, and says all that "3′ end" beside it would.
	expect(names.filter((name) => !words.includes(name))).toEqual(["3′ end"]);
	expect(words.filter((word) => /^\d+$/.test(word)).map(Number)).toEqual([
		10, 20, 30, 40, 50, 60, 70,
	]);
	expect(words).toEqual(expect.arrayContaining(["5′", "3′"]));
	expect(
		wordsAt(layout, 16, false).filter(({ key }) => key.startsWith("part")),
	).toEqual([]);
});

test("the words of a long RNA find their places while a pane is made larger", () => {
	const layout = layoutOf(elementsOf(built("long", 5000, 5)));
	const begun = performance.now();
	const { unit } = fittedWith(layout, { width: 1000, height: 600 }, true);
	expect(performance.now() - begun).toBeLessThan(900);
	expect(wordsAt(layout, unit, true).length).toBeGreaterThan(20);
});

test("a word takes a place that it only just fits in, and none that a base is in", () => {
	/** Bases all round a hole, so near to each other that nothing fits between them. */
	const round = (left: number, right: number, top: number, bottom: number) => {
		const bases: { x: number; y: number }[] = [];
		for (let x = left - 40; x <= right + 40; x += 4)
			for (let y = top - 40; y <= bottom + 40; y += 4)
				if (x <= left || x >= right || y <= top || y >= bottom)
					bases.push({ x, y });
		return bases;
	};
	const word = {
		key: "word",
		text: "word",
		width: 40,
		height: 16,
		// Its edge begins there.
		from: { x: -20, y: 0 },
		towards: 0,
		near: 0,
		far: 0,
	};
	expect(placed([word], round(-24, 24, -12, 12), 2)).toEqual([
		{ key: "word", text: "word", at: { x: 0, y: 0 } },
	]);
	for (const [left, right, top, bottom] of [
		[-20, 24, -12, 12],
		[-24, 20, -12, 12],
		[-24, 24, -8, 12],
		[-24, 24, -12, 8],
	])
		expect(placed([word], round(left, right, top, bottom), 2)).toEqual([]);
});

test("numbers are further apart where the drawing is small", () => {
	const layout = layoutOf(elementsOf(RECORDS.large));
	const numbers = (unit: number) =>
		wordsAt(layout, unit, false)
			.map(({ text }) => Number(text))
			.filter((number) => number > 0);
	expect(numbers(8).some((number) => number % 20 === 10)).toBe(true);
	expect(numbers(0.7).filter((number) => number % 50 > 0)).toEqual([]);
});

test("the words are beside the drawing where a pane has room, and take no more than their part of a small one", () => {
	const layout = layoutOf(elementsOf(RECORDS["tRNA-Phe"]));
	const wide = { width: 900, height: 500 };
	const view = fittedWith(layout, wide, true);
	for (const word of wordsAt(layout, view.unit, true)) {
		const { left, right, top, bottom } = boxOf(word);
		expect(left).toBeGreaterThanOrEqual(view.x * view.unit - wide.width / 2);
		expect(right).toBeLessThanOrEqual(view.x * view.unit + wide.width / 2);
		expect(top).toBeGreaterThanOrEqual(view.y * view.unit - wide.height / 2);
		expect(bottom).toBeLessThanOrEqual(view.y * view.unit + wide.height / 2);
	}
	const small = fittedWith(layout, { width: 200, height: 400 }, true);
	expect(small.unit * layout.box.width).toBeGreaterThan(110);
});
