// The arc diagram of a secondary structure (docs/design/workspace-interaction.md, section 13): first what is drawn where, then the
// same by hand on the development page.
import { expect, type Page, test } from "@playwright/test";
import {
	arcsOf,
	bendFor,
	heightAt,
	isThrough,
} from "../src/viewers/structure/arcs";
import { awayFrom, pointOn } from "../src/viewers/structure/crossing";
import { RECORDS } from "../src/viewers/structure/dev/records";
import { elementsOf } from "../src/viewers/structure/elements";
import {
	fittedWith,
	sizeOf,
	wordsAt,
	wordsIn,
} from "../src/viewers/structure/names";
import {
	hasLetters,
	heightOfLine,
	isWithin,
	LARGEST,
	letterAt,
	radiusAt,
	toPane,
} from "../src/viewers/structure/view";
import { DEV } from "./components-page";

const ALL = Object.entries(RECORDS);

test.describe("what is drawn where", () => {
	for (const [key, record] of ALL)
		test(`${key}: every pair is half a circle over a straight line, and all of it is in the box`, () => {
			const elements = elementsOf(record);
			const { bases, lines, parts, box } = arcsOf(elements);
			expect(bases).toEqual(
				[...record.sequence].map((_, i) => ({ x: i + 1, y: 0 })),
			);
			const drawn: string[] = [];
			elements.list.forEach((element, index) => {
				expect(parts[index].element).toBe(element);
				const pairs = "pairs" in element ? element.pairs : [];
				expect(lines[index], element.name).toHaveLength(pairs.length);
				pairs.forEach(([i, j], n) => {
					const curve = lines[index][n];
					expect([curve[0], curve[3]]).toEqual([bases[i - 1], bases[j - 1]]);
					const top = pointOn(curve, 0.5);
					expect(top.x).toBeCloseTo((i + j) / 2);
					expect(top.y).toBeCloseTo((i - j) / 2);
					// No more than a twentieth of its height from a true circle.
					for (const share of [0.1, 0.25, 0.4]) {
						const { x, y } = pointOn(curve, share);
						const reach = Math.hypot(x - (i + j) / 2, y) / ((j - i) / 2);
						expect(Math.abs(reach - 1)).toBeLessThan(0.05);
					}
					expect(top.y).toBeGreaterThanOrEqual(box.y - 1e-9);
					drawn.push(`${i} ${j}`);
				});
			});
			expect(drawn.sort()).toEqual(
				record.pairs
					.map(([i, j]) => `${Math.min(i, j)} ${Math.max(i, j)}`)
					.sort(),
			);
			if (record.pairs.length > 0)
				expect(box.y).toBeCloseTo(
					-Math.max(...record.pairs.map(([i, j]) => Math.abs(j - i))) / 2,
				);
		});

	for (const [key, record] of ALL.filter(([key]) => key !== "huge"))
		test(`${key}: an outline has its own bases in it, its own arcs, and no other base`, () => {
			const elements = elementsOf(record);
			const { bases, lines, parts } = arcsOf(elements);
			parts.forEach(({ element, outlines }, index) => {
				const isIn = (point: { x: number; y: number }) =>
					outlines.some((outline) => isWithin(outline, point));
				const own = new Set(
					[
						...element.ranges,
						...("closing" in element ? element.closing : []).flatMap(
							([i, j]): [number, number][] => [
								[i, i],
								[j, j],
							],
						),
					].flatMap(([from, to]) =>
						Array.from({ length: to - from + 1 }, (_, i) => from + i),
					),
				);
				// The outline of an end is round its own bases alone.
				const isEnd = /end|Linker|Unpaired/i.test(element.name);
				const wrong = bases.flatMap((point, i) => {
					const isAsked =
						!isEnd || element.ranges.some(([a, b]) => a <= i + 1 && i < b);
					return isAsked && isIn(point) !== own.has(i + 1) ? [i + 1] : [];
				});
				expect(wrong, element.name).toEqual([]);
				for (const curve of lines[index])
					expect(isIn(pointOn(curve, 0.5)), element.name).toBe(true);
			});
		});

	test("in a low pane the wide arcs are flatter, and no arc crosses one that lies in it", () => {
		for (const [key, record] of ALL) {
			const elements = elementsOf(record);
			// Where half circles have room they are half circles.
			expect(bendFor(elements, { width: 400, height: 4000 }), key).toBe(0);
			for (const bend of [0.05, 0.25, 0.5, 0.8, 1]) {
				const { lines, box, parts } = arcsOf(elements, bend);
				const arcs = elements.list.flatMap((element, index) =>
					"pairs" in element
						? element.pairs.map((pair, n) => ({
								pair,
								curve: lines[index][n],
								kind: element.kind,
							}))
						: [],
				);
				let highest = 0;
				let previous: (typeof arcs)[number] | undefined;
				for (const { pair, curve, kind } of arcs) {
					const [i, j] = pair;
					const top = -pointOn(curve, 0.5).y;
					highest = Math.max(highest, top);
					expect(top, `${key} ${i} ${j}`).toBeLessThanOrEqual(
						(j - i) / 2 + 1e-9,
					);
					if (j - i <= 8)
						expect(top).toBeCloseTo(((j - i) / 2) * Math.min(1, 1.5 - bend));
					// The next pair of the same helix, all along its arc.
					if (previous && kind === previous.kind) {
						const [k, l] = previous.pair;
						if (k < i && j < l) {
							const over = previous.curve;
							const lowest = Array.from({ length: 21 }, (_, n) => {
								const { x, y } = pointOn(curve, n / 20);
								const above = Array.from({ length: 401 }, (_, m) =>
									pointOn(over, m / 400),
								).reduce((a, b) =>
									Math.abs(a.x - x) < Math.abs(b.x - x) ? a : b,
								);
								return y - above.y;
							});
							expect(Math.min(...lowest), `${key} ${i} ${j}`).toBeGreaterThan(
								0,
							);
						}
					}
					previous = { pair, curve, kind };
				}
				expect(box.y, key).toBeCloseTo(-highest);
				for (const { outlines, element } of parts)
					if ("pairs" in element && record.sequence.length < 1000)
						for (const one of lines[elements.list.indexOf(element)])
							expect(
								outlines.some((outline) =>
									isWithin(outline, pointOn(one, 0.5)),
								),
								`${key} ${element.name}`,
							).toBe(true);
			}
		}
	});

	test("a low and wide pane is used, and its letters can be read", () => {
		const elements = elementsOf(RECORDS["RNA-001"]);
		const drawn = (size: { width: number; height: number }) => {
			const bend = bendFor(elements, size);
			const { unit } = fittedWith(arcsOf(elements, bend), size, true);
			return { bend, unit, share: (71 * unit) / size.width };
		};
		// The more room above the line the rounder they are.
		const low = drawn({ width: 1200, height: 260 });
		const middle = drawn({ width: 1200, height: 420 });
		expect(low.bend).toBeGreaterThan(middle.bend);
		expect(low.bend).toBeLessThanOrEqual(1);
		expect(low.share).toBeGreaterThan(0.7);
		expect(middle.share).toBeGreaterThan(0.6);
		const usual = drawn({ width: 960, height: 520 });
		expect(usual.share).toBeGreaterThan(0.8);
		expect(hasLetters(usual.unit, true)).toBe(true);
	});

	for (const width of [320, 700, 1200])
		test(`the names of the stems stand over their arcs and those of the loops under the line, in ${width} pixels`, () => {
			for (const [key, record] of ALL) {
				const elements = elementsOf(record);
				const layout = arcsOf(elements);
				if (record.sequence.length === 0) continue;
				const size = { width, height: 420 };
				const view = fittedWith(layout, size, true);
				const words = wordsAt(layout, view.unit, true);
				for (const { key: word, text, at } of words) {
					const [kind, value] = word.split(" ");
					if (kind === "end") continue;
					if (kind === "number") {
						expect(at.y, `${key} ${text}`).toBeGreaterThan(0);
						continue;
					}
					const { element } = layout.parts[Number(value)];
					if (!("pairs" in element)) {
						expect(at.y, `${key} ${text}`).toBeGreaterThan(0);
						continue;
					}
					expect(at.y, `${key} ${text}`).toBeLessThan(0);
					// The arc that it stands on is its own: that of no other stem is nearer, but for one that goes over the name.
					const box = sizeOf(word, text);
					const away = layout.lines.map((curves) =>
						Math.min(
							...curves.flatMap((curve) =>
								Array.from({ length: 101 }, (_, i) => {
									const { x, y } = pointOn(curve, i / 100);
									if (y * view.unit < at.y) return Number.POSITIVE_INFINITY;
									const [right, down] = [
										Math.abs(at.x - x * view.unit) - box.width / 2,
										Math.abs(at.y - y * view.unit) - box.height / 2,
									];
									return Math.hypot(Math.max(0, right), Math.max(0, down));
								}),
							),
						),
					);
					const own = away[Number(value)];
					expect(own, `${key} ${text}`).toBeLessThan(14);
					const nearer = away.flatMap((one, n) =>
						one < own - 3 && elements.list[n].kind === "stem"
							? [elements.list[n].name]
							: [],
					);
					// Where a name is wider than its arc, those beside it are under the name too: there it stands over the middle of its own.
					const [i, j] = element.pairs[0];
					if ((j - i) * view.unit < box.width)
						expect(
							Math.abs(at.x - ((i + j) / 2) * view.unit),
							`${key} ${text}`,
						).toBeLessThan(box.width / 2);
					else if (element.kind === "stem")
						expect(nearer, `${key} ${text}`).toEqual([]);
				}
				// And none of them lies on another.
				words.forEach((a, n) => {
					for (const b of words.slice(n + 1)) {
						const [one, two] = [sizeOf(a.key, a.text), sizeOf(b.key, b.text)];
						expect(
							Math.abs(a.at.x - b.at.x) >= (one.width + two.width) / 2 ||
								Math.abs(a.at.y - b.at.y) >= (one.height + two.height) / 2,
							`${key}: ${a.text} and ${b.text}`,
						).toBe(true);
					}
				});
				// All of it is in the pane, as far as this small one can hold it.
				for (const point of [
					{ x: 1, y: 0 },
					{ x: record.sequence.length, y: 0 },
					{ x: layout.box.x, y: layout.box.y },
				]) {
					const { x, y } = toPane(view, size, point);
					expect(x).toBeGreaterThan(0);
					expect(x).toBeLessThan(size.width);
					expect(y).toBeGreaterThan(0);
					expect(y).toBeLessThan(size.height);
				}
			}
		});

	test("in a pane that shows a part, no word is cut, and a stem whose top is out of it is named at its own arcs", () => {
		const cut: string[] = [];
		const over: string[] = [];
		const wrong: string[] = [];
		const [size, small] = [
			{ width: 1200, height: 560 },
			{ width: 480, height: 260 },
		];
		let named = 0;
		let unnamed = 0;
		for (const key of ["RNA-001", "pseudoknot", "kissing", "large"] as const)
			for (const pane of [size, small]) {
				const { length, ...elements } = elementsOf(RECORDS[key]);
				const layout = arcsOf({ length, ...elements }, 0.2);
				const fit = fittedWith(layout, pane, true);
				for (const times of [1.5, 4, 12])
					for (let part = 0; part <= 12; part++) {
						// No larger than it can be zoomed to.
						const unit = Math.min(LARGEST, fit.unit * times);
						const view = {
							unit,
							x: 1 + (part * (length - 1)) / 12,
							y: (60 - pane.height / 2) / unit,
						};
						const placed = wordsAt(layout, unit, true);
						const words = wordsIn(layout, placed, view, pane);
						for (const { key: word, text, at } of words) {
							const { x, y } = toPane(view, pane, {
								x: at.x / unit,
								y: at.y / unit,
							});
							const { width, height } = sizeOf(word, text);
							if (
								x < width / 2 ||
								x > pane.width - width / 2 ||
								y < height / 2 ||
								y > pane.height - height / 2
							)
								cut.push(`${key} ${text}`);
							for (const other of words) {
								if (other.key === word) break;
								const its = sizeOf(other.key, other.text);
								if (
									Math.abs(other.at.x - at.x) < (its.width + width) / 2 - 1 &&
									Math.abs(other.at.y - at.y) < (its.height + height) / 2 - 1
								)
									over.push(`${key} ${text} ${other.text}`);
							}
						}
						const old = new Set(placed);
						for (const word of words.filter((one) => !old.has(one))) {
							const { width, height } = sizeOf(word.key, word.text);
							const box = {
								x: (word.at.x - width / 2 - 9) / unit,
								y: (word.at.y - height / 2 - 9) / unit,
								width: (width + 18) / unit,
								height: (height + 18) / unit,
							};
							const own = layout.lines[Number(word.key.slice(5))];
							if (!own.some((line) => isThrough(line, box)))
								wrong.push(`${key} ${word.text}`);
						}
						// Those that can be followed for a while in the middle of the pane.
						const middle = {
							x: view.x - pane.width / 4 / unit,
							y: view.y - pane.height / 4 / unit,
							width: pane.width / 2 / unit,
							height: pane.height / 2 / unit,
						};
						const all = new Set(words.map((one) => one.key));
						const at = new Set(placed.map((one) => one.key));
						layout.lines.forEach((lines, index) => {
							const name = `part ${index}` as const;
							if (!at.has(name) || !lines.some((l) => isThrough(l, middle)))
								return;
							if (all.has(name)) named++;
							else unnamed++;
						});
					}
			}
		expect(cut).toEqual([]);
		expect(over).toEqual([]);
		expect(wrong).toEqual([]);
		expect(named).toBeGreaterThan(400);
		expect(unnamed / named).toBeLessThan(0.05);
	});

	test("the largest stems are named first, beside their arcs, or over them where there is no room", () => {
		const elements = elementsOf(RECORDS.large);
		const layout = arcsOf(elements, 0.2);
		const { unit } = fittedWith(layout, { width: 1200, height: 560 }, true);
		const words = wordsAt(layout, unit, true);
		const named = new Set(words.map(({ key }) => key));
		const stems = elements.list
			.flatMap((element, index) =>
				element.kind === "stem"
					? [
							{
								name: element.name,
								isNamed: named.has(`part ${index}`),
								wide: element.pairs[0][1] - element.pairs[0][0],
							},
						]
					: [],
			)
			.sort((a, b) => b.wide - a.wide);
		expect(stems.slice(0, 8).filter(({ isNamed }) => !isNamed)).toEqual([]);
		expect(stems.some(({ isNamed }) => !isNamed)).toBe(true);
		// Some of them not at the top of their arc, since another name is there or an arc goes through.
		const aside = words.filter(({ key, at }) => {
			const [kind, value] = key.split(" ");
			const curve = layout.lines[Number(value)]?.[0];
			if (kind !== "part" || !curve) return false;
			return Math.abs(at.x / unit - (curve[0].x + curve[3].x) / 2) > 5 / unit;
		});
		expect(aside.length).toBeGreaterThan(0);
		// A thin line from a loop to its name goes through no other word.
		for (const width of [420, 700, 1200])
			for (const [key, record] of ALL) {
				if (record.sequence.length === 0) continue;
				const all = arcsOf(elementsOf(record), 0.2);
				const view = fittedWith(all, { width, height: 420 }, true);
				const placed = wordsAt(all, view.unit, true);
				const crossed = placed.flatMap((name) =>
					placed.filter((other) => {
						if (!name.leads || other === name) return false;
						const { width, height } = sizeOf(other.key, other.text);
						return (
							Math.abs(other.at.x - name.at.x) < width / 2 &&
							other.at.y + height / 2 > name.leads.y &&
							other.at.y - height / 2 < name.at.y - 8
						);
					}),
				);
				expect(
					crossed.map(({ text }) => text),
					`${key} ${width}`,
				).toEqual([]);
			}
	});

	test("a rod of 3,000 bases is drawn at once", () => {
		const rod = {
			sequence: "GC".repeat(1500),
			pairs: Array.from({ length: 1490 }, (_, i) => [i + 1, 3000 - i] as const),
		};
		const elements = elementsOf(rod);
		const from = performance.now();
		const layout = arcsOf(elements, 0.2);
		const { unit } = fittedWith(layout, { width: 1200, height: 448 }, true);
		for (const times of [1, 5, 20, 80]) wordsAt(layout, unit * times, true);
		// It took seconds while every arc was gone along for every name.
		expect(performance.now() - from).toBeLessThan(600);
	});

	test("how near an arc is, and whether it goes through a box, are the same as gone along it", () => {
		const { lines } = arcsOf(elementsOf(RECORDS.kissing), 0.35);
		for (const curve of lines.flat()) {
			const along = Array.from({ length: 6001 }, (_, i) =>
				pointOn(curve, i / 6000),
			);
			const [from, , , to] = curve;
			const top = pointOn(curve, 0.5);
			for (const share of [-0.1, 0.02, 0.23, 0.5, 0.71, 1.05])
				for (const high of [0.1, 0.5, 0.9, 1.1]) {
					const at = {
						x: from.x + (to.x - from.x) * share,
						y: top.y * high,
					};
					const least = Math.min(
						...along.map(({ x, y }) => Math.hypot(x - at.x, y - at.y)),
					);
					expect(awayFrom(curve, at, 99)).toBeCloseTo(least, 2);
				}
			expect(
				isThrough(curve, { ...top, x: top.x - 1, width: 2, height: 0.5 }),
			).toBe(true);
			const over = { x: top.x - 1, y: top.y - 0.5, width: 2, height: 0.4 };
			expect(isThrough(curve, over)).toBe(false);
		}
	});

	test("the line goes down only once the arcs are cut off, and no further than its names leave room", () => {
		const { box } = arcsOf(elementsOf(RECORDS["RNA-001"]));
		const size = { width: 900, height: 900 };
		const fit = fittedWith(arcsOf(elementsOf(RECORDS["RNA-001"])), size, true);
		const at = (times: number) =>
			heightOfLine({ box }, fit, size, fit.unit * times);
		const first = toPane(fit, size, { x: 0, y: 0 }).y;
		expect(at(1)).toBeCloseTo(first);
		expect(at(0.5)).toBeCloseTo(first);
		const isCut = (first - 28) / box.height / fit.unit;
		expect(at(isCut * 0.999)).toBeCloseTo(first);
		expect(at(isCut * 1.01)).toBeGreaterThan(first);
		expect(at(9)).toBe(840);
	});

	test("a letter is never too small to read, and its base is as high as it", () => {
		for (let unit = 1; unit < 60; unit += 0.5) {
			const high = 2 * radiusAt(unit, true);
			expect(high, `${unit}`).toBeGreaterThanOrEqual(7);
			if (!hasLetters(unit, true)) continue;
			expect(letterAt(unit) * unit, `${unit}`).toBeGreaterThanOrEqual(10);
			expect(high, `${unit}`).toBeGreaterThanOrEqual(13);
		}
	});

	test("a loop has its name at the longest run of its bases, and the widest stems are named first", () => {
		const elements = elementsOf(RECORDS.large);
		const layout = arcsOf(elements);
		for (const { element, stands } of layout.parts) {
			if (!stands || element.ranges.length === 0) continue;
			const longest = Math.max(...element.ranges.map(([a, b]) => b - a));
			expect(
				element.ranges.some(
					([a, b]) => b - a === longest && stands.x === (a + b) / 2,
				),
				element.name,
			).toBe(true);
		}
		const words = wordsAt(
			layout,
			fittedWith(layout, { width: 320, height: 420 }, true).unit,
			true,
		).map(({ text }) => text);
		const widest = elements.list
			.flatMap((element) => (element.kind === "stem" ? [element] : []))
			.sort(
				(a, b) => b.pairs[0][1] - b.pairs[0][0] - a.pairs[0][1] + a.pairs[0][0],
			)
			.slice(0, 3);
		for (const { name } of widest) expect(words).toContain(name);
	});

	test("whether an arc goes through a box is told as going along it would", () => {
		const { lines } = arcsOf(elementsOf(RECORDS["RNA-001"]), 0.3);
		let through = 0;
		const wrong: string[] = [];
		for (const curve of lines.flat().filter((_, i) => i % 3 === 0)) {
			const points = Array.from({ length: 2001 }, (_, i) =>
				pointOn(curve, i / 2000),
			);
			for (const { x, y } of points.filter((_, i) => i % 400 === 100))
				expect(heightAt(curve, x)).toBeCloseTo(-y, 6);
			for (let x = -4; x < 76; x += 3.7)
				for (let y = -30; y < 4; y += 2.3) {
					const box = { x, y, width: 5.1, height: 1.7 };
					const isIn = points.some(
						(at) => at.x > x && at.x < x + 5.1 && at.y > y && at.y < y + 1.7,
					);
					if (isIn) through++;
					// Along the line itself nothing is written.
					if (y + 1.7 > -0.05) continue;
					if (isThrough(curve, box) !== isIn) wrong.push(`${x} ${y}`);
				}
		}
		expect(through).toBeGreaterThan(100);
		// Where one only touches a corner the steps can miss it.
		expect(wrong.length).toBeLessThan(through / 50);
	});

	test("one base, and one pair", () => {
		const one = arcsOf(elementsOf({ sequence: "A", pairs: [] }));
		expect(one.box).toEqual({ x: 1, y: -0, width: 0, height: 0 });
		expect(one.outward).toEqual([{ x: 0, y: 1 }]);
		const pair = arcsOf(elementsOf({ sequence: "GAAAC", pairs: [[1, 5]] }));
		expect(pair.lines.flat()).toHaveLength(1);
		expect(pair.box).toEqual({ x: 1, y: -2, width: 4, height: 2 });
	});
});

test.describe("by hand", () => {
	test.use({ baseURL: DEV, viewport: { width: 900, height: 640 } });
	const MOD = process.platform === "darwin" ? "Meta" : "Control";
	const drawing = (page: Page) =>
		page.getByRole("application", { name: /secondary structure$/ });
	const base = (page: Page, position: number) =>
		drawing(page).locator(`circle[data-position="${position}"]`);
	const readout = (page: Page) => page.locator("[data-slot=readout]");
	const selection = (page: Page) => page.locator("[data-slot=selection]");
	const outline = (page: Page) => page.locator("[data-slot=drawing-outline]");
	const button = (page: Page, name: string) =>
		page.getByRole("button", { name, exact: true });
	const placeOf = async (page: Page, position: number) => {
		const box = await base(page, position).boundingBox();
		if (!box) throw new Error(`base ${position} is not drawn`);
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	};
	async function changes(page: Page, from: string, to: string) {
		await button(page, `Drawn as: ${from}`).click();
		await page.getByRole("menuitemradio", { name: to }).click();
		await expect(button(page, `Drawn as: ${to}`)).toBeVisible();
		await expect(page.getByRole("menu")).toHaveCount(0);
	}
	async function opens(page: Page, record = "RNA-001") {
		await page.goto(`/?structure=${record}`);
		await expect(base(page, 1)).toBeVisible({ timeout: 30_000 });
		await changes(page, "Drawing", "Arc diagram");
		await expect
			.poll(async () =>
				Math.abs((await placeOf(page, 1)).y - (await placeOf(page, 30)).y),
			)
			.toBeLessThan(0.1);
	}
	/** The middle of the arc between the two. */
	const topOf = async (
		page: Page,
		i: number,
		j: number,
		record: keyof typeof RECORDS = "RNA-001",
	) => {
		const [a, b] = [await placeOf(page, i), await placeOf(page, j)];
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("there is no pane");
		const elements = elementsOf(RECORDS[record]);
		const { lines } = arcsOf(elements, bendFor(elements, pane));
		const curve = lines
			.flat()
			.find(([from, , , to]) => from.x === i && to.x === j);
		if (!curve) throw new Error(`${i} and ${j} are no pair`);
		return {
			x: (a.x + b.x) / 2,
			y: a.y + (pointOn(curve, 0.5).y * (b.x - a.x)) / (j - i),
		};
	};
	async function drags(
		page: Page,
		from: { x: number; y: number },
		to: { x: number; y: number },
	) {
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, {
			steps: 4,
		});
		await page.mouse.move(to.x, to.y, { steps: 4 });
		await page.mouse.up();
	}

	test("the other form shows what this one was moved to, and all where all was in view", async ({
		page,
	}) => {
		await opens(page);
		await page.getByText("Stem 3", { exact: true }).click();
		await expect(selection(page)).toContainText("Stem 3 of RNA-001: ");
		await changes(page, "Arc diagram", "Drawing");
		await expect(button(page, "Move the view left")).toHaveCount(0);
		await expect(selection(page)).toContainText("Stem 3 of RNA-001: ");
		await expect(page.locator("[data-slot=arcs]")).toHaveCount(0);
		await changes(page, "Drawing", "Arc diagram");
		await expect(page.locator("[data-slot=arcs]")).toHaveCount(3);
		await expect(button(page, "Move the view left")).toHaveCount(0);
		await page.goto("/?structure=large");
		await expect(base(page, 1)).toBeVisible({ timeout: 30_000 });
		await drawing(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("Stem 9");
		await page.keyboard.press("Enter");
		await expect(selection(page)).toContainText("Stem 9 of ");
		const text = (await selection(page).textContent()) ?? "";
		const at = Number(text.match(/: (\d+)/)?.[1]);
		const isSeen = async () => {
			const pane = await drawing(page).boundingBox();
			const { x, y } = await placeOf(page, at);
			const next = await placeOf(page, at + 1);
			return (
				!!pane &&
				x > pane.x &&
				x < pane.x + pane.width &&
				y > pane.y &&
				y < pane.y + pane.height &&
				// And large enough to be told from the next one.
				Math.hypot(x - next.x, y - next.y) > 6
			);
		};
		expect(await isSeen()).toBe(true);
		await changes(page, "Drawing", "Arc diagram");
		await expect.poll(isSeen).toBe(true);
		await expect(button(page, "Move the view left")).toHaveCount(1);
		await changes(page, "Arc diagram", "Drawing");
		await expect.poll(isSeen).toBe(true);
	});

	test("what a double click takes is what is shown under the pointer", async ({
		page,
	}) => {
		await opens(page, "kissing");
		for (const name of ["Stem 1", "Pseudoknot 1", "Hairpin loop 1"]) {
			const word = drawing(page).getByText(name, { exact: true });
			await word.hover();
			await expect(outline(page)).toHaveAttribute("data-name", name);
			await word.dblclick();
			await expect(selection(page)).toContainText(`${name} of `);
			await page.keyboard.press("Escape");
			await expect(selection(page)).toHaveText("Cleared");
		}
		const { pairs } = elementsOf(RECORDS.kissing).list.find(
			({ kind }) => kind === "pseudoknot",
		) as { pairs: readonly (readonly [number, number])[] };
		const top = await topOf(page, pairs[0][0], pairs[0][1], "kissing");
		await page.mouse.move(top.x, top.y);
		await expect(outline(page)).toHaveAttribute("data-name", "Pseudoknot 1");
		await page.mouse.dblclick(top.x, top.y);
		await expect(selection(page)).toContainText("Pseudoknot 1 of ");
	});

	test("the line stays in the pane however far the arcs are zoomed into", async ({
		page,
	}) => {
		await opens(page, "large");
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("there is no pane");
		const middle = Math.round(pane.x + pane.width / 2);
		// Over an arc, far above the line, with nothing selected.
		await page.mouse.move(middle, Math.round(pane.y + pane.height / 3));
		const line = (await placeOf(page, 1)).y;
		await page.keyboard.down(MOD);
		for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -120);
		await page.keyboard.up(MOD);
		const distance = async () =>
			(await placeOf(page, 2)).x - (await placeOf(page, 1)).x;
		await expect.poll(distance).toBeGreaterThan(8);
		// It goes down with the size, so that nothing is empty under it while the arcs are cut off above, but for its numbers and names.
		const foot = pane.y + pane.height;
		const low = (await placeOf(page, 1)).y;
		expect(low).toBeGreaterThan(line);
		expect(foot - low).toBeCloseTo(60, 0);
		await button(page, "Fit").click();
		for (let i = 0; i < 6; i++) await button(page, "Zoom in").click();
		expect((await placeOf(page, 1)).y).toBeLessThan(foot - 59);
		// And up again.
		for (let i = 0; i < 6; i++) await button(page, "Zoom out").click();
		await expect
			.poll(async () => (await placeOf(page, 1)).y)
			.toBeCloseTo(line, -1);
		// Where the person has put it, it stays.
		for (let i = 0; i < 6; i++) await button(page, "Zoom in").click();
		const from = { x: middle, y: Math.round(pane.y + pane.height / 3) };
		await drags(page, from, { x: from.x, y: from.y - 40 });
		const own = (await placeOf(page, 1)).y;
		await button(page, "Zoom in").click();
		expect((await placeOf(page, 1)).y).toBeCloseTo(own, 0);
	});

	test("the arcs of the selected pairs are drawn as selected", async ({
		page,
	}) => {
		await opens(page);
		const arcs = page.locator("[data-slot=selected-arcs]");
		await page.getByText("Stem 2", { exact: true }).click();
		const curves = async () =>
			((await arcs.getAttribute("d")) ?? "").split("M").length - 1;
		const text = (await selection(page).textContent()) ?? "";
		expect(await curves()).toBe(Number(text.match(/(\d+) pairs/)?.[1]));
		// Under the letters, not through them.
		const isUnder = await arcs.evaluate((at) => {
			const letter = at.closest("svg")?.querySelector("circle[data-position]");
			return (
				!!letter &&
				(at.compareDocumentPosition(letter) &
					Node.DOCUMENT_POSITION_FOLLOWING) >
					0
			);
		});
		expect(isUnder).toBe(true);
		// One strand alone has no pair that is selected.
		await drags(page, await placeOf(page, 10), await placeOf(page, 14));
		await expect(selection(page)).toContainText("(10–14)");
		await expect(arcs).toHaveCount(0);
	});

	test("dragging along the line selects from there to here, both ways, and does not move the drawing", async ({
		page,
	}) => {
		await opens(page);
		const before = await placeOf(page, 1);
		const [a, b] = [await placeOf(page, 14), await placeOf(page, 29)];
		await drags(page, a, { x: b.x, y: b.y + 40 });
		await expect(selection(page)).toContainText("16 nt of RNA-001 (14–29)");
		await expect(readout(page)).toContainText("A29 · paired with U12");
		await drags(page, b, a);
		await expect(selection(page)).toContainText("16 nt of RNA-001 (14–29)");
		await expect(readout(page)).toContainText("14 · ");
		// Beyond the end it is the last base.
		const last = await placeOf(page, 72);
		await drags(page, await placeOf(page, 70), { x: last.x + 60, y: last.y });
		await expect(selection(page)).toContainText("3 nt of RNA-001 (70–72)");
		expect(await placeOf(page, 1)).toEqual(before);
	});

	test("with Mod it adds to what is selected, with Shift it changes the run", async ({
		page,
	}) => {
		await opens(page);
		const at = (position: number) => placeOf(page, position);
		await drags(page, await at(3), await at(6));
		await page.keyboard.down(MOD);
		await drags(page, await at(40), await at(44));
		await page.keyboard.up(MOD);
		await expect(selection(page)).toContainText(
			"9 nt of RNA-001: 3–6 and 40–44",
		);
		await page.keyboard.down("Shift");
		await drags(page, await at(46), await at(48));
		await page.keyboard.up("Shift");
		await expect(selection(page)).toContainText(
			"13 nt of RNA-001: 3–6 and 40–48",
		);
	});

	test("what is dragged is selected when the pointer is let go: until then Escape leaves what was there", async ({
		page,
	}) => {
		await opens(page);
		await page.getByText("Stem 3", { exact: true }).click();
		const said = page.locator("[aria-live=polite].sr-only");
		await expect(said).toContainText("Stem 3 of RNA-001");
		const [a, b] = [await placeOf(page, 14), await placeOf(page, 29)];
		const goes = async () => {
			await page.mouse.move(a.x, a.y);
			await page.mouse.down();
			await page.mouse.move(b.x, b.y, { steps: 6 });
			// It is seen, in the drawing and in words, and not yet said to be selected.
			await expect(selection(page)).toHaveText("16 nt of RNA-001 (14–29)");
			await expect(said).toContainText("Stem 3 of RNA-001");
		};
		await drawing(page).focus();
		await goes();
		await page.keyboard.press("Escape");
		await expect(selection(page)).toContainText("Stem 3 of RNA-001: ");
		await page.mouse.up();
		await expect(selection(page)).toContainText("Stem 3 of RNA-001: ");
		await goes();
		await page.mouse.up();
		await expect(said).toContainText("16 nt of RNA-001 (14–29)");
		// A drag that the system ends selects nothing either.
		await page.mouse.move(a.x, a.y);
		await page.mouse.down();
		await page.mouse.move(a.x + 60, a.y, { steps: 3 });
		await expect(selection(page)).not.toContainText("(14–29)");
		await drawing(page).dispatchEvent("pointercancel", { pointerId: 1 });
		await page.mouse.up();
		await expect(selection(page)).toHaveText("16 nt of RNA-001 (14–29)");
	});

	test("dragging anywhere else moves the drawing and selects nothing", async ({
		page,
	}) => {
		await opens(page);
		const before = await placeOf(page, 30);
		const from = { x: before.x, y: before.y - 60 };
		await drags(page, from, { x: from.x - 80, y: from.y - 30 });
		const after = await placeOf(page, 30);
		expect(after.x - before.x).toBeCloseTo(-80, 0);
		expect(after.y - before.y).toBeCloseTo(-30, 0);
		await expect(selection(page)).toContainText("Click a base, an arc");
		// A name is on its way to nothing: what is dragged there is the drawing.
		const name = await page
			.getByText("Hairpin loop 1", { exact: true })
			.boundingBox();
		if (!name) throw new Error("the name is not drawn");
		await drags(
			page,
			{ x: name.x + 20, y: name.y + 8 },
			{ x: name.x + 60, y: name.y + 8 },
		);
		expect((await placeOf(page, 30)).x - after.x).toBeCloseTo(40, 0);
		await expect(selection(page)).toContainText("Click a base, an arc");
	});

	test("selected pairs of a pseudoknot stay dashed", async ({ page }) => {
		await opens(page, "kissing");
		await drawing(page).focus();
		await page.keyboard.press(`${MOD}+a`);
		const arcs = page.locator("[data-slot=selected-arcs]");
		await expect(arcs).toHaveCount(2);
		await expect(arcs.first()).toHaveCSS("stroke-dasharray", "none");
		await expect(arcs.last()).toHaveCSS("stroke-dasharray", "5px, 3px");
	});

	test("a click takes what is shaded, and one on the free ground nothing", async ({
		page,
	}) => {
		await opens(page);
		const at = await placeOf(page, 20);
		const inside = { x: at.x, y: at.y - 40 };
		await page.mouse.move(inside.x, inside.y);
		await expect(outline(page)).toHaveAttribute("data-name", "Hairpin loop 1");
		await page.mouse.click(inside.x, inside.y);
		await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001: ");
		// Beside what is there, with the key that adds.
		await page.keyboard.down(MOD);
		const other = await placeOf(page, 47);
		await page.mouse.click(other.x, other.y - 40);
		await page.keyboard.up(MOD);
		await expect(selection(page)).toContainText("nt of RNA-001: ");
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("there is no pane");
		const before = await selection(page).textContent();
		await page.mouse.move(pane.x + 10, pane.y + 10);
		await expect(outline(page)).toHaveCount(0);
		await page.mouse.click(pane.x + 10, pane.y + 10);
		expect(await selection(page).textContent()).toBe(before);
	});

	test("a loop's name stands under its own bases, and a line leads to it", async ({
		page,
	}) => {
		await opens(page, "large");
		// All names of loops that are written, at once.
		const wrong = await drawing(page).evaluate((svg) => {
			const places = new Map(
				[...svg.querySelectorAll("circle[data-position]")].map((at) => {
					const { x, width } = at.getBoundingClientRect();
					return [Number(at.getAttribute("data-position")), x + width / 2];
				}),
			);
			return [...svg.querySelectorAll("text[data-part]")]
				.flatMap((at) => {
					const { x, y, width } = at.getBoundingClientRect();
					const line = svg
						.querySelector('circle[data-position="1"]')
						?.getBoundingClientRect().y;
					if (y < (line ?? 0)) return [];
					return [
						{
							name: at.textContent ?? "",
							x: x + width / 2,
							places: [...places],
						},
					];
				})
				.map(({ name, x, places }) => {
					const near = places.reduce((a, b) =>
						Math.abs(b[1] - x) < Math.abs(a[1] - x) ? b : a,
					);
					return [name, near[0]] as const;
				});
		});
		expect(wrong.length).toBeGreaterThan(12);
		const { list } = elementsOf(RECORDS.large);
		for (const [name, position] of wrong) {
			const element = list.find((one) => one.name === name);
			const runs = element?.ranges.length
				? element.ranges
				: element && "closing" in element
					? element.closing
					: [];
			// One pixel holds more than a base here.
			expect(
				runs.some(([from, to]) => position >= from - 2 && position <= to + 2),
				`${name} at ${position}`,
			).toBe(true);
		}
	});

	test("T goes back to what is selected, and Mod+Z brings back what was", async ({
		page,
	}) => {
		await opens(page, "large");
		await drawing(page).focus();
		// Without a selection to where the person is.
		await page.keyboard.press("t");
		await expect(page.locator("[aria-live=polite].sr-only")).toHaveText(
			"G1 is in view",
		);
		await page.keyboard.press("g");
		await page.keyboard.type("Hairpin loop 19");
		await page.keyboard.press("Enter");
		await expect(selection(page)).toContainText("Hairpin loop 19 of ");
		const near = async () =>
			(await placeOf(page, 635)).x - (await placeOf(page, 634)).x;
		await expect.poll(near).toBeGreaterThan(8);
		const wide = await near();
		await page.keyboard.press("0");
		await expect.poll(near).toBeLessThan(2);
		await page.keyboard.press("t");
		await expect.poll(near).toBeCloseTo(wide, 0);
		await expect(page.locator("[aria-live=polite].sr-only")).toHaveText(
			"What is selected is in view",
		);
		// And that stays said.
		await page.waitForTimeout(500);
		await expect(page.locator("[aria-live=polite].sr-only")).toHaveText(
			"What is selected is in view",
		);
		await page.keyboard.press("0");
		await expect.poll(near).toBeLessThan(2);
		await page.keyboard.press("Escape");
		await expect(selection(page)).toHaveText("Cleared");
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).toContainText("Hairpin loop 19 of ");
		// It is only brought into sight, and all of it is: nothing comes nearer.
		expect(await near()).toBeLessThan(2);
		// Before it nothing was selected, and before that there is nothing.
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).toHaveText("Cleared");
		await page.keyboard.press(`${MOD}+z`);
		await expect(readout(page)).toHaveText(
			"There is no earlier selection to bring back",
		);
	});

	test("pressing again and again goes back through the selections, and on again", async ({
		page,
	}) => {
		await opens(page);
		await drawing(page).focus();
		const all = ["1–3", "5–9", "12–17", "20–22", "40–45"];
		for (const one of all) {
			await page.keyboard.press("g");
			await page.keyboard.type(one.replace("–", "-"));
			await page.keyboard.press("Enter");
			await expect(selection(page)).toContainText(`(${one})`);
		}
		for (const one of all.slice(0, 4).reverse()) {
			await page.keyboard.press(`${MOD}+z`);
			await expect(selection(page)).toContainText(`(${one})`);
		}
		for (const one of all.slice(1)) {
			await page.keyboard.press(`${MOD}+Shift+z`);
			await expect(selection(page)).toContainText(`(${one})`);
		}
		await page.keyboard.press(`${MOD}+Shift+z`);
		await expect(readout(page)).toHaveText("There is no later selection");
		// After another selection there is nothing to go on to.
		await page.keyboard.press(`${MOD}+z`);
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Enter");
		await page.keyboard.press(`${MOD}+Shift+z`);
		await expect(readout(page)).toHaveText("There is no later selection");
	});

	test("a run by the keyboard is one step, and a long way can be gone back", async ({
		page,
	}) => {
		await opens(page);
		await drawing(page).focus();
		// From the bare cursor.
		for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
		for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
		await expect(selection(page)).toContainText("(4–8)");
		// The cursor alone was moved between two runs: they are two steps.
		await page.keyboard.press("ArrowRight");
		for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
		await expect(selection(page)).toContainText("(9–12)");
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).toContainText("(4–8)");
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).not.toContainText("nt of");
		await page.keyboard.press(`${MOD}+Shift+z`);
		await expect(selection(page)).toContainText("(4–8)");
		for (let i = 0; i < 30; i++) {
			await page.keyboard.press("ArrowRight");
			await page.keyboard.press("Enter");
		}
		for (let i = 0; i < 30; i++) await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).toContainText("(4–8)");
	});

	test("a stray click is taken back, whatever it did", async ({ page }) => {
		await opens(page);
		const at = async (position: number) => base(page, position);
		await (await at(6)).click();
		await (await at(8)).click({ modifiers: ["Shift"] });
		await (await at(20)).click({ modifiers: [MOD] });
		await (await at(23)).click({ modifiers: ["Shift"] });
		const built = "7 nt of RNA-001: 6–8 and 20–23";
		await expect(selection(page)).toHaveText(built);
		// It grows over everything, or loses one base.
		await (await at(41)).click({ modifiers: ["Shift"] });
		await expect(selection(page)).toContainText("6–8 and 20–41");
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).toHaveText(built);
		await (await at(21)).click({ modifiers: [MOD] });
		await expect(selection(page)).toContainText("6–8, 20 and 22–23");
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).toHaveText(built);
		// Shift goes on from where it had begun.
		await (await at(25)).click({ modifiers: ["Shift"] });
		await expect(selection(page)).toContainText("6–8 and 20–25");
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).toHaveText(built);
		// A run that is made longer with the keys is one step.
		for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowRight");
		await expect(selection(page)).toContainText("6–8 and 20–27");
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).toHaveText(built);
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page)).toHaveText("4 nt of RNA-001: 6–8 and 20");
	});

	test("a stem that is gone to has its name in sight, and no word is cut at the edge", async ({
		page,
	}) => {
		await opens(page, "large");
		const names = drawing(page).locator("text[data-part]");
		const goes = async (to: string) => {
			await drawing(page).focus();
			await page.keyboard.press("g");
			await page.keyboard.type(to);
			await page.keyboard.press("Enter");
			await expect(selection(page)).toContainText("lncRNA-7");
		};
		const cut = () =>
			drawing(page).evaluate((svg) => {
				const pane = svg.getBoundingClientRect();
				return [...svg.querySelectorAll("text:not([data-position])")]
					.filter((one) => /^(\d+|[A-Z][a-z].*)$/.test(one.textContent ?? ""))
					.filter((one) => {
						const { left, right, top, bottom } = one.getBoundingClientRect();
						return (
							left < pane.left - 1 ||
							right > pane.right + 1 ||
							top < pane.top - 1 ||
							bottom > pane.bottom + 1
						);
					})
					.map((one) => one.textContent);
			});
		for (const stem of ["Stem 33", "Stem 1", "Stem 17", "Stem 37"]) {
			await goes(stem);
			await expect(names.getByText(stem, { exact: true })).toHaveCount(1);
			expect(await cut(), stem).toEqual([]);
		}
		for (const range of ["600-620", "330-342", "1001-1008"]) {
			await goes(range);
			expect(await cut(), range).toEqual([]);
		}
		// Nor under the buttons that move the view, which show once the pointer is here.
		const first = await button(page, "Move the view left").boundingBox();
		const last = await button(page, "Move the view down").boundingBox();
		if (!first || !last) throw new Error("there are no buttons");
		const isOver = (box: {
			x: number;
			y: number;
			width: number;
			height: number;
		}) =>
			box.x + box.width > first.x &&
			box.x < last.x + last.width &&
			box.y + box.height > first.y &&
			box.y < first.y + first.height;
		const hidden: string[] = [];
		for (let i = 0; i < 24; i++) {
			await page.keyboard.press("Alt+ArrowRight");
			for (const one of await names.all()) {
				const box = await one.boundingBox();
				if (box && isOver(box)) hidden.push((await one.textContent()) ?? "");
			}
		}
		expect(hidden).toEqual([]);
	});

	test("what is under a pointer that lies still is said again once the drawing has moved", async ({
		page,
	}) => {
		await opens(page, "large");
		const { x, y } = await placeOf(page, 300);
		await page.mouse.move(x, y - 90);
		await page.mouse.move(x, y - 91);
		const said = [await readout(page).textContent()];
		const wrong: string[] = [];
		for (let i = 0; i < 10; i++) {
			await page.keyboard.down(MOD);
			await page.mouse.wheel(0, i < 7 ? -160 : 160);
			await page.keyboard.up(MOD);
			await page.mouse.move(x, y - 91);
			await page.waitForTimeout(60);
			const still = await readout(page).textContent();
			await page.mouse.move(x + 1, y - 91);
			await page.mouse.move(x, y - 91);
			await page.waitForTimeout(30);
			const moved = await readout(page).textContent();
			said.push(still);
			if (still !== moved) wrong.push(`${still}, not ${moved}`);
		}
		expect(wrong).toEqual([]);
		expect(new Set(said).size).toBeGreaterThan(1);
	});

	test("in a narrow window both strands of a stem are named, and the mean is left out before it is cut", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 480, height: 700 });
		await opens(page, "large");
		await drawing(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("Stem 33");
		await page.keyboard.press("Enter");
		await expect(selection(page)).toContainText("606–613 and 677–684, 8 pairs");
		const seen = () =>
			selection(page).evaluate((text) => {
				const mean = document.querySelector("[data-slot=mean]");
				const row = text.parentElement?.getBoundingClientRect();
				const at = mean?.getBoundingClientRect();
				return {
					isCut: text.scrollWidth > text.clientWidth,
					isMeanSeen: !!at && !!row && at.top < row.bottom - 1,
					isMeanCut: !!at && !!row && at.right > row.right + 1,
				};
			});
		expect(await seen()).toEqual({
			isCut: false,
			isMeanSeen: false,
			isMeanCut: false,
		});
		await page.setViewportSize({ width: 900, height: 640 });
		await expect
			.poll(seen)
			.toEqual({ isCut: false, isMeanSeen: true, isMeanCut: false });
	});

	test("once another drawing is chosen the keys go to it", async ({ page }) => {
		await page.goto("/?structure=RNA-001");
		await expect(drawing(page)).toBeVisible();
		await button(page, "Drawn as: Drawing").click();
		await page.getByRole("menuitemradio", { name: "Arc diagram" }).click();
		await expect(drawing(page)).toBeFocused();
		// With the pointer: neither a cursor nor the keys' hint, until a key is pressed.
		const cursor = page.locator("[data-slot=drawing-cursor]");
		expect(await cursor.count()).toBe(0);
		await expect(selection(page)).toContainText("Click a base, an arc");
		await page.keyboard.press("ArrowRight");
		await expect(cursor).toHaveCount(1);
		await expect(readout(page)).toContainText("G2");
		// With the keys: Enter chooses, and the same press selects nothing.
		await button(page, "Drawn as: Arc diagram").focus();
		await page.keyboard.press("Enter");
		await expect(
			page.getByRole("menuitemradio", { name: "Arc diagram" }),
		).toBeFocused();
		await page.keyboard.press("ArrowUp");
		await expect(
			page.getByRole("menuitemradio", { name: "Drawing" }),
		).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(button(page, "Drawn as: Drawing")).toBeVisible();
		await expect(drawing(page)).toBeFocused();
		await expect(cursor).toHaveCount(1);
		await expect(selection(page)).toContainText("Arrows move");
	});

	test("after a run the next Go to is shown, and Escape during one moves nothing", async ({
		page,
	}) => {
		await opens(page, "large");
		await drawing(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("212-220");
		await page.keyboard.press("Enter");
		await expect(selection(page)).toContainText("(212–220)");
		await drags(page, await placeOf(page, 212), await placeOf(page, 216));
		await expect(selection(page)).toContainText("(212–216)");
		await page.keyboard.press("g");
		await page.keyboard.type("900");
		await page.keyboard.press("Enter");
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("there is no pane");
		await expect
			.poll(async () => {
				const { x } = await placeOf(page, 900);
				return x > pane.x && x < pane.x + pane.width;
			})
			.toBe(true);
		// The run is given up: the person stays where they are, and keeps what was selected.
		const from = await placeOf(page, 900);
		const to = await placeOf(page, 904);
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move(to.x, to.y, { steps: 3 });
		await expect(selection(page)).toContainText("(900–904)");
		// Until it is over no other key does anything.
		await page.keyboard.press("s");
		await expect(selection(page)).toContainText("(900–904)");
		await page.keyboard.press("Escape");
		await expect(selection(page)).toHaveText("1 nt of lncRNA-7 (900)");
		expect((await placeOf(page, 900)).x).toBeCloseTo(from.x, 0);
		await page.mouse.up();
		await expect(selection(page)).toHaveText("1 nt of lncRNA-7 (900)");
	});

	test("a second finger does nothing while the first one selects", async ({
		page,
	}) => {
		await opens(page);
		const touches = (type: string, pointerId: number, position: number) =>
			placeOf(page, position).then(({ x, y }) =>
				drawing(page).evaluate(
					(svg, [type, pointerId, x, y]) => {
						// A finger that only the page knows of cannot be captured.
						(svg as SVGSVGElement).setPointerCapture = () => {};
						svg.dispatchEvent(
							new PointerEvent(type as string, {
								pointerId: pointerId as number,
								clientX: x as number,
								clientY: y as number,
								pointerType: "touch",
								bubbles: true,
								cancelable: true,
							}),
						);
					},
					[type, pointerId, x, y] as const,
				),
			);
		await touches("pointerdown", 11, 14);
		await touches("pointermove", 11, 24);
		await expect(selection(page)).toContainText("(14–24)");
		await touches("pointerdown", 12, 50);
		await touches("pointermove", 12, 60);
		await touches("pointerup", 12, 60);
		await expect(selection(page)).toContainText("(14–24)");
		await touches("pointercancel", 12, 60);
		await touches("pointermove", 11, 26);
		await touches("pointerup", 11, 26);
		await expect(selection(page)).toHaveText("13 nt of RNA-001 (14–26)");
		await touches("pointerdown", 12, 50);
		await touches("pointerup", 12, 50);
		await expect(selection(page)).toHaveText("1 nt of RNA-001 (50)");
	});

	test("on an arc it is that arc which is taken, whatever is drawn over it", async ({
		page,
	}) => {
		await opens(page, "kissing");
		const elements = elementsOf(RECORDS.kissing);
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("there is no pane");
		const { lines } = arcsOf(elements, bendFor(elements, pane));
		const [a, b] = [await placeOf(page, 1), await placeOf(page, 2)];
		const unit = b.x - a.x;
		const wrong: string[] = [];
		for (const [index, element] of elements.list.entries())
			for (const curve of lines[index])
				for (const share of [0.3, 0.42, 0.5, 0.66]) {
					const on = pointOn(curve, share);
					// Where two cross either may be meant.
					const others = lines.filter((_, other) => other !== index).flat();
					if (others.some((other) => awayFrom(other, on, 1) * unit < 3))
						continue;
					await page.mouse.move(a.x + (on.x - 1) * unit, a.y + on.y * unit);
					const name = await outline(page).getAttribute("data-name");
					if (name !== element.name)
						wrong.push(`${name} for ${element.name} at ${share}`);
				}
		expect(wrong).toEqual([]);
		// At its foot there is the base.
		const foot = await placeOf(page, 6);
		await page.mouse.click(foot.x, foot.y - 9);
		await expect(selection(page)).toContainText("1 nt of ");
	});

	test("in a pane that gets lower something is in sight whatever was looked at", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 900, height: 1000 });
		await opens(page);
		for (let i = 0; i < 3; i++) await button(page, "Zoom in").click();
		await drawing(page).focus();
		for (let i = 0; i < 40; i++) await page.keyboard.press("Alt+ArrowUp");
		await page.setViewportSize({ width: 900, height: 480 });
		const isSeen = () =>
			drawing(page).evaluate((svg) => {
				const pane = svg.getBoundingClientRect();
				const arcs = svg
					.querySelector("[data-slot=arcs]")
					?.getBoundingClientRect();
				return (
					!!arcs && arcs.top < pane.bottom - 20 && arcs.bottom > pane.top + 20
				);
			});
		await expect.poll(isSeen).toBe(true);
	});

	test("the other form is told, and shows the bases round the cursor", async ({
		page,
	}) => {
		await opens(page, "large");
		await drawing(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("900");
		await page.keyboard.press("Enter");
		await expect(readout(page)).toContainText("900 · ");
		await changes(page, "Arc diagram", "Drawing");
		await expect(page.locator("[aria-live=polite].sr-only")).toContainText(
			"Drawn as: Drawing",
		);
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("there is no pane");
		const { x, y } = await placeOf(page, 900);
		expect(x).toBeGreaterThan(pane.x);
		expect(x).toBeLessThan(pane.x + pane.width);
		expect(y).toBeGreaterThan(pane.y);
		expect(y).toBeLessThan(pane.y + pane.height);
	});

	test("the other form shows where the cursor is, also at the edge of what was shown", async ({
		page,
	}) => {
		await opens(page, "large");
		await drawing(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("600");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Escape");
		await expect(readout(page)).toContainText("600 · ");
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("there is no pane");
		// Until it is close to the edge, far from the middle.
		for (let i = 0; i < 60; i++) {
			const { x } = await placeOf(page, 600 + i);
			if (x > pane.x + pane.width - 110) break;
			await page.keyboard.press("ArrowRight");
		}
		const at = Number(
			/^[A-Z](\d+) · /.exec((await readout(page).textContent()) ?? "")?.[1],
		);
		expect(at).toBeGreaterThan(608);
		await changes(page, "Arc diagram", "Drawing");
		const { x, y } = await placeOf(page, at);
		// There it is in the middle of what is shown.
		expect(Math.abs(x - pane.x - pane.width / 2)).toBeLessThan(pane.width / 4);
		expect(Math.abs(y - pane.y - pane.height / 2)).toBeLessThan(
			pane.height / 4,
		);
	});

	test("the line of a long RNA goes down as it is zoomed, stays while the drawing goes to the side, and is in sight in a lower pane", async ({
		page,
	}) => {
		await opens(page, "huge");
		const pane = async () => {
			const box = await drawing(page).boundingBox();
			if (!box) throw new Error("there is no pane");
			return box;
		};
		const under = async () => {
			const { y, height } = await pane();
			return y + height - (await placeOf(page, 1)).y;
		};
		const { x, y, width, height } = await pane();
		await page.mouse.move(x + width / 2, y + height / 2);
		await page.keyboard.down(MOD);
		for (let i = 0; i < 14; i++) await page.mouse.wheel(0, -160);
		await page.keyboard.up(MOD);
		await expect.poll(under).toBeCloseTo(60, 0);
		// Two fingers are never quite level.
		for (let i = 0; i < 8; i++) await page.mouse.wheel(40, i % 2 ? 6 : -9);
		await page.waitForTimeout(100);
		expect(await under()).toBeCloseTo(60, 0);
		// Nor do they begin so: what counts is where they go in the end.
		await page.waitForTimeout(250);
		await page.mouse.wheel(1, 3);
		for (let i = 0; i < 6; i++) await page.mouse.wheel(30, 3);
		await page.waitForTimeout(100);
		expect(await under()).toBeCloseTo(60, 0);
		await page.mouse.move(x + width / 2, y + 60);
		await page.mouse.down();
		await page.mouse.move(x + width / 2 - 90, y + 65, { steps: 5 });
		await page.mouse.up();
		expect(await under()).toBeCloseTo(60, 0);
		await page.setViewportSize({ width: 900, height: 480 });
		await expect.poll(under).toBeCloseTo(60, 0);
		await page.setViewportSize({ width: 900, height: 640 });
		await expect.poll(under).toBeCloseTo(60, 0);
		// Moved on purpose it goes at once, and stays there.
		await drawing(page).focus();
		await page.keyboard.press("Alt+ArrowUp");
		await expect.poll(under).toBeCloseTo(20, 0);
		await page.keyboard.press("+");
		await page.waitForTimeout(100);
		expect(await under()).toBeCloseTo(20, 0);
		// All of it, and it begins anew.
		await page.keyboard.press("0");
		await expect.poll(under).toBeGreaterThan(60);
		// Two fingers that go up take the line along, by as much as they went: also what was too little to tell.
		await page.mouse.move(x + width / 2, y + height / 2);
		await page.keyboard.down(MOD);
		for (let i = 0; i < 14; i++) await page.mouse.wheel(0, -160);
		await page.keyboard.up(MOD);
		await expect.poll(under).toBeCloseTo(60, 0);
		await page.waitForTimeout(250);
		for (let i = 0; i < 6; i++) await page.mouse.wheel(1, -5);
		await expect.poll(under).toBeCloseTo(30, 0);
	});

	test("an arc is found from beside it, and a base at its foot before it", async ({
		page,
	}) => {
		await opens(page);
		const { x, y } = await topOf(page, 1, 72);
		await page.mouse.move(x, y - 4);
		await expect(outline(page)).toHaveAttribute("data-name", "Stem 1");
		await page.mouse.move(x + 60, y - 14);
		await expect(outline(page)).toHaveCount(0);
		await drawing(page).focus();
		for (let i = 0; i < 2; i++) await page.keyboard.press("-");
		const [a, b] = [await placeOf(page, 7), await placeOf(page, 8)];
		const unit = b.x - a.x;
		expect(unit * 0.55).toBeLessThan(5);
		await page.mouse.move(b.x - unit * 0.45, b.y);
		await expect(outline(page)).toHaveAttribute("data-name", "Multiloop 1");
	});

	test("under forced colours what is selected is told apart by wider arcs", async ({
		page,
	}) => {
		await page.emulateMedia({ forcedColors: "active" });
		await opens(page);
		await drawing(page).focus();
		await page.keyboard.press("s");
		const wide = (slot: string) =>
			page
				.locator(`[data-slot=${slot}] path, path[data-slot=${slot}]`)
				.first()
				.evaluate((path) =>
					Number.parseFloat(getComputedStyle(path).strokeWidth),
				);
		expect(await wide("selected-arcs")).toBeGreaterThanOrEqual(3);
		expect(await wide("arcs")).toBeLessThan(2);
	});

	test("after Escape in the menu of forms the person is at its button again", async ({
		page,
	}) => {
		await opens(page);
		const menu = button(page, "Drawn as: Arc diagram");
		await menu.focus();
		await page.keyboard.press("Enter");
		await expect(
			page.getByRole("menuitemradio", { name: "Arc diagram" }),
		).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(menu).toBeFocused();
	});

	test("along the line the drawing moves to the side only, however large it is", async ({
		page,
	}) => {
		await opens(page);
		await drawing(page).focus();
		for (let i = 0; i < 9; i++) await page.keyboard.press("+");
		const { y } = await placeOf(page, 1);
		for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
		expect((await placeOf(page, 31)).y).toBeCloseTo(y, 0);
	});

	test("a run goes on where the pane ends", async ({ page }) => {
		await opens(page, "large");
		await drawing(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("200-230");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Escape");
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("there is no pane");
		// The line is low in it: all that there is to see is above.
		const start = await placeOf(page, 215);
		expect((start.y - pane.y) / pane.height).toBeGreaterThan(0.7);
		expect(start.y).toBeLessThan(pane.y + pane.height - 40);
		await page.mouse.move(start.x, start.y);
		await page.mouse.down();
		for (let i = 0; i < 40; i++)
			await page.mouse.move(
				pane.x + pane.width - 4 - (i % 2) * 3,
				start.y + (i % 3),
			);
		await page.mouse.up();
		const text = (await selection(page).textContent()) ?? "";
		const to = Number(text.match(/\(215–(\d+)\)/)?.[1]);
		expect(to).toBeGreaterThan(260);
		// What was taken last is in sight.
		const { x } = await placeOf(page, to);
		expect(x).toBeLessThan(pane.x + pane.width);
	});

	test("it goes on by itself while the pointer is held at the edge, and ends with it", async ({
		page,
	}) => {
		await opens(page, "large");
		await drawing(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("200-230");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Escape");
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("there is no pane");
		const start = await placeOf(page, 215);
		await page.mouse.move(start.x, start.y);
		await page.mouse.down();
		await page.mouse.move(pane.x + pane.width - 3, start.y, { steps: 3 });
		const end = async () =>
			Number(
				((await selection(page).textContent()) ?? "").match(
					/\(215–(\d+)\)/,
				)?.[1],
			);
		// The pointer does not move any more.
		await expect.poll(end).toBeGreaterThan(300);
		await page.mouse.up();
		const last = await end();
		await page.waitForTimeout(400);
		expect(await end()).toBe(last);
		// Held in the middle it goes nowhere.
		const { x, y } = await placeOf(page, last - 12);
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x - 30, y, { steps: 3 });
		await expect(selection(page)).not.toContainText("(215–");
		const text = await selection(page).textContent();
		await page.waitForTimeout(400);
		expect(await selection(page).textContent()).toBe(text);
		await page.mouse.up();
	});

	test("a stem is shown and taken by its arcs, a loop by the ground under them", async ({
		page,
	}) => {
		await opens(page);
		const arc = await topOf(page, 12, 29);
		await page.mouse.move(arc.x, arc.y);
		await expect(outline(page)).toHaveAttribute("data-name", "Stem 2");
		await page.mouse.click(arc.x, arc.y);
		await expect(selection(page)).toContainText("Stem 2 of RNA-001: ");
		const under = { x: arc.x, y: (await placeOf(page, 20)).y - 24 };
		await page.mouse.move(under.x, under.y);
		await expect(outline(page)).toHaveAttribute("data-name", "Hairpin loop 1");
		await page.mouse.dblclick(under.x, under.y);
		await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001: ");
	});

	test("the arc of the base under the pointer, and under the cursor, is drawn stronger", async ({
		page,
	}) => {
		await opens(page, "pseudoknot");
		const lit = page.locator("[data-slot=line-of-pair]");
		const { pairs } = elementsOf(RECORDS.pseudoknot).list.find(
			({ kind }) => kind === "stem",
		) as { pairs: readonly (readonly [number, number])[] };
		const [i, j] = pairs[1];
		await base(page, i).hover();
		const box = await lit.boundingBox();
		const [a, b] = [await placeOf(page, i), await placeOf(page, j)];
		expect((box?.x ?? 0) + (box?.width ?? 0) / 2).toBeCloseTo(
			(a.x + b.x) / 2,
			0,
		);
		expect(box?.width).toBeGreaterThan((b.x - a.x) * 0.95);
		await page.mouse.move(2, 2);
		await expect(lit).toHaveCount(0);
		await drawing(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("Pseudoknot 1");
		await page.keyboard.press("Enter");
		await expect(lit).toHaveCount(1);
		// Its arcs cross others: they are told apart by their dashes as well.
		const dashes = (slot: string) =>
			page
				.locator(`[data-slot=${slot}] path`)
				.first()
				.evaluate((path) => getComputedStyle(path).strokeDasharray);
		expect(await dashes("crossing-pairs")).not.toBe("none");
		expect(await dashes("arcs")).toBe("none");
	});

	test("the kind of a pair is marked at the top of its arc, and the bases of a long RNA can be seen", async ({
		page,
	}) => {
		await opens(page);
		const mark = drawing(page).locator("[data-pair]");
		await expect(mark).toHaveCount(1);
		const box = await mark.boundingBox();
		expect(box?.width).toBeGreaterThan(3);
		const line = (await placeOf(page, 1)).y;
		expect(box?.y).toBeLessThan(line - 60);
		await page.goto("/?structure=huge");
		await expect(base(page, 1)).toBeVisible({ timeout: 30_000 });
		await changes(page, "Drawing", "Arc diagram");
		const one = await base(page, 1500).boundingBox();
		expect(one?.width).toBeLessThan(1);
		expect(one?.height).toBeGreaterThan(6);
	});
});
