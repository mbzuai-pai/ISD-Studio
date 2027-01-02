// The sequence with its tracks, over a record's drawing and its model (docs/design/workspace-interaction.md, section 13).
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	RECORDS,
	tracksOf,
	unusualOf,
} from "../src/viewers/structure/dev/records";
import { valueAt } from "../src/viewers/structure/paint";
import { meanOf, valueText } from "../src/viewers/structure/say";
import { NOTHING, stillSelected } from "../src/viewers/structure/selection";
import {
	allOf,
	atSize,
	begun,
	columnsOf,
	goneTo,
	hurried,
	isPartly,
	keptOf,
	leftOf,
	moved,
	peakOf,
	positionAt,
	positionInPane,
	showing,
	ticksOf,
	zoomed,
} from "../src/viewers/tracks/along";
import {
	broughtIn,
	firstHeight,
	hiddenBy,
	naturalHeight,
	openedHeight,
	rowAt,
	rowsOf,
	shownOf,
} from "../src/viewers/tracks/heights";
import { DEV, MODULES } from "./components-page";

test.describe("along the line", () => {
	const long = { length: 1190, width: 760 };
	const short = { length: 72, width: 760 };

	test("a short record is shown whole, and a long one begins so that it can be read", () => {
		expect(begun(short)).toEqual(allOf(short));
		expect(allOf(short).cell).toBeCloseTo(760 / 72);
		expect(allOf({ length: 4, width: 760 }).cell).toBe(16);
		expect(begun(long)).toEqual({ cell: 10, before: 0 });
		// Whole as long as it has its letters.
		const wide = { length: 90, width: 760 };
		expect(begun(wide)).toEqual(allOf(wide));
		expect(begun({ length: 96, width: 760 }).cell).toBe(10);
		expect(isPartly(begun(long), long)).toBe(true);
		expect(isPartly(allOf(long), long)).toBe(false);
	});

	test("what is under the pointer stays there while it gets larger or smaller, and nothing goes beyond the ends", () => {
		const view = atSize({ cell: 10, before: 400 }, long);
		for (const factor of [1.5, 1 / 1.5, 0.2, 3]) {
			const next = zoomed(view, long, factor, 300);
			expect(next.before + 300 / next.cell, `${factor}`).toBeCloseTo(430);
		}
		expect(zoomed(view, long, 1e-6)).toEqual({
			cell: 760 / 1190,
			before: 0,
		});
		expect(zoomed(view, long, 1e6).cell).toBe(28);
		expect(moved(view, long, 1e9).before).toBe(0);
		const end = moved(view, long, -1e9);
		expect(leftOf(end, 1191)).toBeCloseTo(760);
		// All of it is in sight: there is nowhere to go.
		expect(moved(allOf(short), short, -100).before).toBe(0);
	});

	test("every base has its place, and every place its base", () => {
		for (const view of [
			allOf(long),
			begun(long),
			atSize({ cell: 3.7, before: 333.3 }, long),
		]) {
			for (const column of columnsOf(view, long)) {
				const middle =
					(leftOf(view, column.from) + leftOf(view, column.to + 1)) / 2;
				if (middle <= 0 || middle >= long.width) continue;
				const at = positionAt(view, long, middle);
				expect(at).toBeGreaterThanOrEqual(column.from);
				expect(at).toBeLessThanOrEqual(column.to);
			}
			expect(positionAt(view, long, -50)).toBeGreaterThanOrEqual(1);
			expect(positionAt(view, long, 1e6)).toBe(1190);
		}
	});

	test("the columns leave no base out and count none twice, at every size and wherever the line is", () => {
		for (const room of [long, short, { length: 30_000, width: 760 }])
			for (const cell of [0.01, 0.02533, 0.4, 0.99, 1, 1.3, 4, 10, 28])
				for (const before of [0, 7.25, 513.9]) {
					const view = atSize({ cell, before }, room);
					const columns = columnsOf(view, room);
					expect(columns[0].from).toBeLessThanOrEqual(
						positionAt(view, room, 0),
					);
					expect(columns[columns.length - 1].to).toBeGreaterThanOrEqual(
						positionAt(view, room, room.width),
					);
					// All at once: there are thousands of them.
					const isRight = columns.slice(1).every((column, i) => {
						const before = columns[i];
						return (
							column.from === before.to + 1 &&
							column.x === before.next &&
							before.x + before.width <= column.x
						);
					});
					expect(isRight, `${cell} from ${before} of ${room.length}`).toBe(
						true,
					);
				}
	});

	test("neighbours that share a column are the same ones wherever the line is moved to", () => {
		const room = { length: 30_000, width: 760 };
		const firsts = (before: number) =>
			columnsOf(atSize({ cell: 0.2, before }, room), room).map(
				({ from }) => from % 5,
			);
		expect(new Set([...firsts(0), ...firsts(12.3), ...firsts(999)])).toEqual(
			new Set([1]),
		);
	});

	test("a column shows the largest of its values, of a signed track the one furthest from zero, and none where none was measured", () => {
		const track = (values: (number | null)[], least: number) => ({
			name: "T",
			values,
			least,
			most: 1,
		});
		const four = { from: 1, to: 4 };
		expect(peakOf(track([0.1, null, 0.9, 0.2], 0), four)).toEqual({
			value: 0.9,
			position: 3,
			mean: expect.closeTo(0.4),
			isWhole: false,
		});
		expect(peakOf(track([0.1, -0.8, 0.5, 0.2], -1), four)).toEqual({
			value: -0.8,
			position: 2,
			mean: expect.closeTo(0),
			isWhole: true,
		});
		expect(peakOf(track([-0.1, -0.8], 0), { from: 1, to: 2 })?.value).toBe(
			-0.1,
		);
		expect(peakOf(track([null, Number.NaN, 1], 0), { from: 1, to: 2 })).toBe(
			undefined,
		);
	});

	test("below zero the lowest value is the one that is furthest from nothing", () => {
		const track = { name: "T", values: [-1, -4, null, -2], least: -5, most: 0 };
		expect(peakOf(track, { from: 1, to: 4 })?.value).toBe(-4);
		expect(peakOf({ ...track, most: 1 }, { from: 1, to: 4 })?.value).toBe(-4);
		expect(
			peakOf(
				{ ...track, values: [20, 29, 21], least: 20, most: 30 },
				{
					from: 1,
					to: 3,
				},
			)?.value,
		).toBe(29);
	});

	test("beyond an edge it is the base at that edge, also where many share a pixel", () => {
		for (const length of [1190, 2982, 30_000]) {
			const room = { length, width: 830 };
			expect(positionInPane(allOf(room), room, 831)).toBe(length);
			expect(positionInPane(allOf(room), room, 1e6)).toBe(length);
			expect(positionInPane(allOf(room), room, -50)).toBe(1);
			const view = atSize({ cell: 10, before: 100 }, room);
			expect(positionInPane(view, room, 1e6)).toBe(183);
			expect(positionInPane(view, room, -1)).toBe(101);
			expect(positionInPane(view, room, 25)).toBe(103);
		}
	});

	test("a view of all of it stays one, however wide its pane gets; another keeps its size", () => {
		for (const room of [long, short]) {
			const kept = keptOf(allOf(room), room);
			for (const width of [200, 760, 1500])
				expect(atSize(kept, { ...room, width })).toEqual(
					allOf({ ...room, width }),
				);
		}
		const view = atSize({ cell: 12, before: 30 }, long);
		expect(keptOf(view, long)).toEqual(view);
	});

	test("where there is nowhere to go a view is the same one, and without any room it has no numbers", () => {
		const all = allOf(short);
		expect(showing(all, short, [1, 1])).toBe(all);
		expect(showing(all, short, [72, 72])).toBe(all);
		const begin = begun(long);
		expect(showing(begin, long, [1, 1])).toBe(begin);
		expect(showing(begin, long, [400, 400])).not.toBe(begin);
		const none = { length: 72, width: 0 };
		expect(ticksOf(allOf(none), none)).toEqual([]);
	});

	test("Shift goes on from the nearest end of what is still selected", () => {
		const ranges = [
			[10, 10],
			[42, 43],
			[45, 46],
		] as const;
		const now = { ...NOTHING, ranges, beside: ranges };
		expect(stillSelected({ ...now, anchor: 44 }).anchor).toBe(43);
		expect(stillSelected({ ...now, anchor: 50 }).anchor).toBe(46);
		expect(stillSelected({ ...now, anchor: 14 }).anchor).toBe(10);
		// Where it is selected it is that base itself.
		expect(stillSelected({ ...now, anchor: 42 }).anchor).toBe(42);
		expect(stillSelected({ ...NOTHING, anchor: 9 }).anchor).toBe(9);
	});

	test("a drag goes on beyond the edge, the faster the further away", () => {
		expect(hurried(0)).toBe(0);
		expect(hurried(1)).toBeLessThan(-10);
		expect(hurried(40)).toBeLessThan(2 * hurried(5));
		expect(hurried(-40)).toBe(-hurried(40));
	});

	test("the numbers stand on round positions, and none is cut by the edge or touches the next", () => {
		for (const room of [long, short, { length: 30_000, width: 430 }])
			for (const cell of [0.01, 0.3, 2, 4.7, 10, 28])
				for (const before of [0, 3.3, 95.2, 420]) {
					const view = atSize({ cell, before }, room);
					const ticks = ticksOf(view, room);
					expect(ticks.length).toBeGreaterThan(0);
					const boxes = ticks.map((at) => {
						const middle = leftOf(view, at) + view.cell / 2;
						const half = `${at}`.length * 3.5;
						return [middle - half, middle + half];
					});
					expect(ticks.every((at) => at === 1 || at % 10 === 0)).toBe(true);
					expect(boxes[0][0]).toBeGreaterThanOrEqual(-6);
					expect(boxes[boxes.length - 1][1]).toBeLessThanOrEqual(
						room.width + 6,
					);
					boxes.slice(1).forEach(([left], i) => {
						expect(left - boxes[i][1]).toBeGreaterThan(8);
					});
				}
	});

	test("what was gone to is in sight as a whole, and large enough to be read where it is short", () => {
		const far = allOf(long);
		const near = goneTo(far, long, [600, 640]);
		expect(near.cell).toBe(10);
		expect(leftOf(near, 600)).toBeGreaterThan(40);
		expect(leftOf(near, 641)).toBeLessThan(long.width - 40);
		const wide = goneTo(begun(long), long, [100, 900]);
		expect(leftOf(wide, 100)).toBeGreaterThan(0);
		expect(leftOf(wide, 901)).toBeLessThan(long.width);
		// What is there already does not move.
		const view = begun(long);
		expect(goneTo(view, long, [20, 30])).toBe(view);
		expect(showing(view, long, [20, 30])).toBe(view);
		// Just beyond the edge it comes clear of that, and from far away to the middle.
		expect(leftOf(showing(view, long, [80, 80]), 81)).toBeCloseTo(
			long.width - 48,
		);
		const middle = (to: typeof view, at: number) =>
			(leftOf(to, at) + leftOf(to, at + 1)) / 2;
		expect(middle(showing(view, long, [200, 200]), 200)).toBeCloseTo(
			long.width / 2,
		);
		const end = moved(view, long, -1e9);
		expect(middle(showing(end, long, [500, 500]), 500)).toBeCloseTo(
			long.width / 2,
		);
	});
});

test.describe("one below the other", () => {
	test("rows are whole, high enough and inside the pane at every height, and the button under them has its place", () => {
		for (let height = 96; height < 1200; height += 23)
			for (let count = 0; count <= 12; count++)
				for (const withButton of [false, true]) {
					const rows = rowsOf(height, count, true, withButton);
					const { room, many, high } = rows;
					const where = `${count} in ${height}`;
					const isCut = many < count;
					expect(many, where).toBeLessThanOrEqual(count);
					expect(high, where).toBeGreaterThanOrEqual(24);
					expect(high, where).toBeLessThanOrEqual(240);
					expect(room.height, where).toBe(Math.max(0, many * (high + 12) - 12));
					if (many > 0) {
						const last = rowAt(rows, many - 1);
						expect(last.top + last.height, where).toBe(room.top + room.height);
						expect(room.top + room.height, where).toBeLessThanOrEqual(
							height - (isCut || withButton ? 28 : 0),
						);
					}
					// Another one would have had no room.
					if (isCut && !withButton)
						expect(room.top + (many + 1) * 36 - 12, where).toBeGreaterThan(
							height - 28,
						);
				}
	});

	test("as high as they open, each has room for its name in two lines, and from one height on there is a first one", () => {
		for (const count of [1, 2, 11]) {
			expect(rowsOf(naturalHeight(count, true), count, true).high).toBe(32);
			expect(
				rowsOf(openedHeight(count, true), count, true, true).high,
			).toBeGreaterThanOrEqual(32);
			const first = firstHeight(count, true);
			expect(rowsOf(first, count, true).many).toBe(1);
			expect(rowsOf(first - 1, count, true).many).toBe(0);
		}
	});

	test("they keep their order, each is reached, and the one that paints the bases is always among them", () => {
		expect(shownOf(0, 4, 9, 0)).toEqual([0, 1, 2, 3]);
		expect(shownOf(3, 4, 9, 0)).toEqual([0, 4, 5, 6]);
		expect(shownOf(3, 4, 9, 5)).toEqual([3, 4, 5, 6]);
		expect(shownOf(3, 4, 9, 8)).toEqual([3, 4, 5, 8]);
		expect(shownOf(99, 4, 9, 2)).toEqual([2, 6, 7, 8]);
		// One alone is the one that the person went to.
		expect(shownOf(3, 1, 9, 0)).toEqual([3]);
		expect(shownOf(3, 0, 9, 0)).toEqual([]);
		for (const many of [1, 2, 5, 9, 12])
			for (const always of [-1, 0, 4, 8])
				for (let first = 0; first < 9; first++)
					for (let one = 0; one < 9; one++) {
						const to = broughtIn(first, many, 9, always, one);
						const where = `${one} from ${first}, ${many} of 9, ${always}`;
						expect(shownOf(to, many, 9, always), where).toContain(one);
						if (shownOf(first, many, 9, always).includes(one))
							expect(
								shownOf(to, many, 9, always),
								`${where} is there already`,
							).toEqual(shownOf(first, many, 9, always));
					}
	});

	test("what is not shown is counted before and after what is, and the one that is always there does not say where that is", () => {
		const hides = (first: number, many: number, always?: number) => {
			const shown = shownOf(first, many, 9, always);
			const { above, below } = hiddenBy(shown, 9, always);
			expect(above + below.length + shown.length).toBe(9);
			return [above, below];
		};
		expect(hides(0, 9)).toEqual([0, []]);
		expect(hides(0, 4)).toEqual([0, [4, 5, 6, 7, 8]]);
		expect(hides(3, 4)).toEqual([3, [7, 8]]);
		expect(hides(5, 4)).toEqual([5, []]);
		// Where none has room all of them are to come.
		expect(hides(0, 0)).toEqual([0, [0, 1, 2, 3, 4, 5, 6, 7, 8]]);
		// At the top, 1 to 3 are between it and those that follow; at the bottom, 3 to 7.
		expect(hides(3, 4, 0)).toEqual([3, [7, 8]]);
		expect(hides(0, 4, 8)).toEqual([0, [3, 4, 5, 6, 7]]);
		expect(hides(4, 1, 4)).toEqual([4, [5, 6, 7, 8]]);
	});
});

test.describe("on the page", () => {
	test.use({ baseURL: DEV, viewport: { width: 1000, height: 800 } });
	const tracks = (page: Page) =>
		page.getByRole("application", { name: /, sequence$/ });
	const pane = (page: Page) => page.locator("[data-view=Tracks]");
	const readout = (page: Page) => page.locator("[data-slot=readout]");
	const selection = (page: Page) => page.locator("[data-slot=selection]");
	const MOD = process.platform === "darwin" ? "Meta" : "Control";
	const opens = async (page: Page, query = "RNA-001") => {
		await page.goto(`/?structure=${query}`);
		await expect(tracks(page)).toBeVisible({ timeout: 30_000 });
		await page.evaluate(() => document.fonts.ready);
	};
	const boxOf = async (at: Locator) => {
		const box = await at.boundingBox();
		if (!box) throw new Error("it is not there");
		return box;
	};
	const letters = (page: Page) =>
		tracks(page).locator("[data-slot=letters] text");
	/** The middle of a base in the row of the sequence, while its letter is there. */
	const placeOf = async (page: Page, position: number) => {
		const box = await boxOf(letters(page).nth(position - 1));
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	};
	const names = (page: Page) =>
		pane(page).getByRole("group", { name: "Colour by" }).getByRole("button");
	/** The two ends of each row's scale, or its value of the base that the person is on. */
	const numbers = (page: Page) =>
		pane(page).locator("[data-slot=track-values]");
	const views = (page: Page) => page.getByRole("group", { name: "Views" });
	const said = (page: Page) =>
		page.locator("[aria-live=polite].sr-only").last();
	const row = (page: Page, name: string) =>
		tracks(page).locator(`[data-track="${name}"]`);
	const drag = async (
		page: Page,
		from: { x: number; y: number },
		to: { x: number; y: number },
	) => {
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move((from.x + to.x) / 2, to.y, { steps: 4 });
		await page.mouse.move(to.x, to.y, { steps: 4 });
		await page.mouse.up();
	};
	const inView = (page: Page) => letters(page).allTextContents();

	test("the letters are those of the record, and the bars stand at the height of their values", async ({
		page,
	}) => {
		await opens(page);
		const record = RECORDS["RNA-001"];
		expect((await inView(page)).join("")).toBe(record.sequence);
		const [shape, difference] = tracksOf(record);
		const barsOf = (name: string) =>
			row(page, name)
				.locator("path")
				.evaluateAll((all) =>
					all.flatMap((path) =>
						[
							...(path.getAttribute("d") ?? "").matchAll(
								/M([\d.]+) ([\d.]+)h([\d.]+)v([\d.]+)/g,
							),
						].map((one) => ({
							slot: path.parentElement?.dataset.slot,
							x: Number(one[1]),
							y: Number(one[2]),
							height: Number(one[4]),
						})),
					),
				);
		const valuesOf = (track: typeof shape) =>
			record.sequence
				.split("")
				.map((_, i) => valueAt(track, i + 1))
				.filter((value) => value !== undefined);
		const all = await barsOf("SHAPE");
		const sorted = (slot: string) =>
			all.filter((one) => one.slot === slot).sort((a, b) => a.x - b.x);
		const [bars, lines] = [sorted("bars"), sorted("lines")];
		const ground = Math.max(...lines.map(({ y }) => y));
		const measured = valuesOf(shape);
		// A line under every base that was measured, over its bar, and none under the others.
		expect(lines.filter(({ y }) => y === ground)).toHaveLength(measured.length);
		expect(measured.length).toBeLessThan(record.sequence.length);
		expect(bars).toHaveLength(measured.length);
		expect(measured).toContain(0);
		const least = Math.min(...measured.filter((value) => value > 0));
		expect(least * 31).toBeLessThan(1);
		bars.forEach(({ x, y, height }, i) => {
			expect(y + height).toBeCloseTo(ground, 3);
			const edge = lines.find((one) => one.x === x && one.y !== ground);
			const value = measured[i];
			// Its upper edge is seen also where its colour is hardly another one than the ground, and however low it is.
			expect(height).toBeCloseTo(value && Math.max(1, value * 31), 1);
			if (value === 0) expect(edge).toBe(undefined);
			else expect(edge?.y).toBeCloseTo(y - 1, 3);
		});
		// What is below zero hangs from the line.
		const both = await barsOf("SHAPE minus prediction");
		const zero = both.find(({ slot }) => slot === "lines")?.y ?? 0;
		const signed = both
			.filter(({ slot }) => slot === "bars")
			.sort((a, b) => a.x - b.x);
		valuesOf(difference).forEach((value, i) => {
			const { y, height } = signed[i];
			expect(Math.abs(height / 15.5 - Math.abs(value))).toBeLessThan(0.07);
			expect(value < 0 ? y - 1 : y + height).toBeCloseTo(zero, 3);
		});
	});

	type Box = { x: number; y: number; width: number; height: number };
	/** The boxes of a path, on the page. */
	const boxesIn = (at: Locator) =>
		at.evaluateAll((all) =>
			all.flatMap((one) => {
				const to = (one as SVGPathElement).getScreenCTM();
				if (!to) throw new Error("it is not drawn");
				return [
					...(one.getAttribute("d") ?? "").matchAll(
						/M(-?[\d.]+) (-?[\d.]+)h([\d.]+)v([\d.]+)/g,
					),
				].map((found) => {
					const [x, y, width, height] = found.slice(1).map(Number);
					const fill = one.getAttribute("fill") ?? "";
					return { x: x + to.e, y: y + to.f, width, height, fill };
				});
			}),
		);
	const middleOf = ({ x, width }: Pick<Box, "x" | "width">) => x + width / 2;
	/** Nobody sees a pixel; the next base is ten away. */
	const areSame = (a: number, b: number, what: string) =>
		expect(Math.abs(a - b), what).toBeLessThan(1.6);

	test("whatever stands over or under a base is that of this base", async ({
		page,
	}) => {
		await opens(page);
		const { sequence } = RECORDS["RNA-001"];
		const all = await letters(page).all();
		const at = (await Promise.all(all.map(boxOf))).map(middleOf);
		expect(at).toHaveLength(72);
		for (const one of await tracks(page).locator("g.tabular-nums text").all()) {
			const position = Number(await one.textContent());
			areSame(middleOf(await boxOf(one)), at[position - 1], `${position}`);
		}
		const cell = at[1] - at[0];
		const isOver = (box: Box, [from, to]: number[], what: string) => {
			areSame(box.x, at[from - 1] - cell / 2, `${what} begins`);
			areSame(box.x + box.width, at[to - 1] + cell / 2, `${what} ends`);
		};
		const stem = tracks(page)
			.locator("[data-slot=parts-row] g")
			.filter({ hasText: "Stem 3" })
			.locator("rect");
		isOver(await boxOf(stem.first()), [34, 41], "Stem 3");
		isOver(await boxOf(stem.last()), [53, 60], "its other strand");
		// Each has its own colour: the one that the base has in the drawing.
		const bars = await boxesIn(
			row(page, "SHAPE").locator("[data-slot=bars] path"),
		);
		const colours = await page
			.locator("circle[data-position]")
			.evaluateAll((all) =>
				all.map((one) => [
					(one as SVGElement).dataset.position,
					getComputedStyle(one).fill,
				]),
			);
		const inDrawing = new Map(
			colours.map(([position, fill]) => [Number(position), fill]),
		);
		const fills = await page.evaluate(
			(all) =>
				all.map((fill) => {
					const one = document.createElementNS(
						"http://www.w3.org/2000/svg",
						"rect",
					);
					one.style.fill = fill;
					document.querySelector("svg")?.append(one);
					const is = getComputedStyle(one).fill;
					one.remove();
					return is;
				}),
			bars.map(({ fill }) => fill),
		);
		expect(new Set(fills).size).toBeGreaterThan(20);
		const [shape] = tracksOf(RECORDS["RNA-001"]);
		const measured = [...sequence].flatMap((_, i) =>
			valueAt(shape, i + 1) === undefined ? [] : [i + 1],
		);
		expect(bars).toHaveLength(measured.length);
		const wrong = measured.filter((position) => {
			const i = bars.findIndex(
				(bar) => Math.abs(middleOf(bar) - at[position - 1]) < 1.6,
			);
			return i < 0 || fills[i] !== inDrawing.get(position);
		});
		expect(wrong).toEqual([]);

		await drag(page, await placeOf(page, 35), await placeOf(page, 52));
		const outline = tracks(page).locator("[data-slot=tracks-selection] rect");
		isOver(await boxOf(outline.last()), [35, 52], "the selection");
		await tracks(page).focus();
		await page.keyboard.press("ArrowLeft");
		const cursor = tracks(page).locator("[data-slot=tracks-cursor] path");
		areSame(middleOf(await boxOf(cursor.last())), at[50], "the keyboard");
	});

	test("the numbers and the strip stand at their bases wherever a long record is, and what is told of the view is what it shows", async ({
		page,
	}) => {
		await opens(page, "large");
		const { sequence } = RECORDS.large;
		await drag(page, await placeOf(page, 20), await placeOf(page, 32));
		const strip = pane(page).locator("[data-slot=tracks-strip]");
		const whole = await boxOf(strip);
		const mark = strip.locator('rect[height="2"]');
		const wanted = whole.x + (26 / sequence.length) * whole.width;
		expect(Math.abs(middleOf(await boxOf(mark)) - wanted)).toBeLessThan(2);
		await tracks(page).focus();
		for (let i = 0; i < 6; i++) await page.keyboard.press("Alt+ArrowRight");
		await expect(said(page)).toHaveText(/^\d+–\d+ of 1190 are in view/);
		const [, from, to] =
			/^(\d+)–(\d+)/.exec((await said(page).textContent()) ?? "") ?? [];
		expect(Number(from)).toBeGreaterThan(20);
		const seen = await inView(page);
		// One more may begin at the very edge.
		expect(
			Math.abs(seen.length - (Number(to) - Number(from) + 1)),
		).toBeLessThan(2);
		expect(seen.slice(0, 30).join("")).toBe(
			sequence.slice(Number(from) - 1, Number(from) + 29),
		);
		const first = Number(from);
		const places = await Promise.all((await letters(page).all()).map(boxOf));
		const numbered = await tracks(page).locator("g.tabular-nums text").all();
		expect(numbered.length).toBeGreaterThan(5);
		for (const one of numbered) {
			const position = Number(await one.textContent());
			areSame(
				middleOf(await boxOf(one)),
				middleOf(places[position - first]),
				`${position}`,
			);
		}
	});

	test("where several share a column the line is broken beside a base that was not measured, and a value beyond the scale has its mark", async ({
		page,
	}) => {
		await opens(page, "large");
		await pane(page).getByRole("button", { name: "Fit" }).click();
		await expect(letters(page)).toHaveCount(0);
		const [shape] = tracksOf(RECORDS.large);
		const { length } = RECORDS.large.sequence;
		const at = row(page, "SHAPE");
		const lines = await boxesIn(at.locator("[data-slot=lines] path"));
		const ground = Math.max(...lines.map(({ y }) => y));
		const isThere = (position: number) =>
			position > length || valueAt(shape, position) !== undefined;
		const pairs = Array.from({ length: length / 2 }, (_, i) => 2 * i + 1);
		const whole = pairs.filter((i) => isThere(i) && isThere(i + 1)).length;
		expect(whole).toBeLessThan(pairs.length - 40);
		expect(lines.filter(({ y }) => y === ground)).toHaveLength(whole);
		// The value that stands behind a mean is faint: a line at its end is not, above zero and below.
		for (const name of ["SHAPE", "SHAPE minus prediction"]) {
			const of = (slot: string) =>
				boxesIn(row(page, name).locator(`[data-slot=${slot}] path`));
			const ends = new Set((await of("lines")).map(({ x, y }) => `${x} ${y}`));
			const peaks = (await of("peaks")).filter(({ height }) => height > 0);
			expect(peaks.length).toBeGreaterThan(400);
			const bare = peaks.filter(
				({ x, y, height }) =>
					!ends.has(`${x} ${y - 1}`) && !ends.has(`${x} ${y + height}`),
			);
			expect(bare).toEqual([]);
		}

		await opens(page, "odd");
		const odd = row(page, "Odd values");
		const bars = await boxesIn(odd.locator("[data-slot=bars] path"));
		const high = Math.min(...bars.map(({ y }) => y));
		const marks = await boxesIn(odd.locator("[data-slot=lines] path"));
		expect(marks.filter(({ y }) => y < high - 2)).toHaveLength(1);
	});

	test("a drag in a view of all of it comes to the end of the record", async ({
		page,
	}) => {
		for (const name of ["large", "huge"] as const) {
			await opens(page, name);
			await pane(page).getByRole("button", { name: "Fit" }).click();
			await expect(letters(page)).toHaveCount(0);
			const { x, y, width } = await boxOf(tracks(page));
			await drag(
				page,
				{ x: x + width - 200, y: y + 60 },
				{ x: x + width + 5, y: y + 60 },
			);
			const { length } = RECORDS[name].sequence;
			await expect(selection(page)).toContainText(`–${length})`);
		}
	});

	test("a scale that does not begin at zero keeps to its row, and long numbers are as exact as there is room for", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1000, height: 1000 });
		await opens(page, "RNA-001&tracks=unusual");
		await page.getByRole("separator").focus();
		await page.keyboard.press("End");
		await expect(names(page)).toHaveCount(6);
		const all = unusualOf(RECORDS["RNA-001"]);
		for (const [i, name] of ["Stem", "Below"].entries()) {
			const { least, most, values } = all[2 + i];
			const label = await boxOf(numbers(page).nth(2 + i));
			const bars = await boxesIn(
				row(page, name).locator("[data-slot=bars] path"),
			);
			expect(bars).toHaveLength(72);
			bars.sort((a, b) => a.x - b.x);
			bars.forEach(({ y, height }, at) => {
				expect(y).toBeGreaterThanOrEqual(label.y - 1);
				expect(y + height).toBeLessThanOrEqual(label.y + label.height + 1);
				const share = (most - (values[at] ?? 0)) / (most - least);
				expect(Math.abs(height - share * label.height)).toBeLessThan(2);
			});
		}
		const shown: string[] = [];
		for (const position of [1, 2, 3, 4]) {
			const { x, y } = await placeOf(page, position);
			await page.mouse.move(x, y);
			await expect(readout(page)).toContainText(`${position} · `);
			shown.push((await numbers(page).nth(4).textContent()) ?? "");
			// A row that has no room for all of it is not enough: the line at the foot tells the values too.
			await expect(readout(page).locator(".sr-only")).toHaveCount(0);
		}
		expect(shown).toEqual(["1234.6", "1.5e6", "1.5e−4", "2e6"]);
		// A track with the name of a stem is none, also where its own value is told.
		await expect(readout(page).locator("span").first()).toContainText("Stem 1");
		const first = await placeOf(page, 1);
		const label = await boxOf(numbers(page).nth(2));
		await page.mouse.move(first.x, label.y + label.height / 2);
		await expect(readout(page)).toHaveText(
			/^A1 · .* · Stem 1 · Stem −10 · SHAPE/,
		);
		await expect(readout(page).locator("span").first()).toHaveText(/Stem 1$/);
		// A name without a single space is cut with a sign.
		const long = names(page).nth(5).locator("span");
		const { width } = await boxOf(numbers(page).nth(5));
		expect(width).toBeGreaterThan(10);
		expect(
			await long.evaluate((one) => one.scrollHeight > one.clientHeight),
		).toBe(true);
		expect((await boxOf(long)).width).toBeLessThan(140);
	});

	test.describe("in development", () => {
		// Two of one key are an error of React's, which only says so where it is not built as it ships.
		test.use({ baseURL: MODULES });
		test("two tracks with one name are two", async ({ page }) => {
			const wrong: string[] = [];
			page.on("console", (one) => {
				if (one.type() === "error") wrong.push(one.text());
			});
			await opens(page, "RNA-001&tracks=unusual");
			await expect(names(page).nth(1)).toHaveAccessibleName("SHAPE (2)");
			await names(page).nth(1).click();
			await expect(names(page).nth(1)).toHaveAttribute("aria-pressed", "true");
			await expect(names(page).first()).toHaveAttribute(
				"aria-pressed",
				"false",
			);
			await tracks(page).focus();
			const told: string[] = [];
			for (const { name, values } of unusualOf(RECORDS["RNA-001"])) {
				await page.keyboard.press("ArrowDown");
				const is = told.includes(name) ? `${name} (2)` : name;
				await expect(said(page)).toContainText(
					`${is} ${valueText(values[0] ?? NaN)}`,
				);
				told.push(name);
			}
			await page.keyboard.press("ArrowDown");
			await expect(said(page)).toContainText("This is the last track");
			// Another record takes their place, and none of them stays.
			await page.evaluate(() => {
				history.pushState(null, "", "/?structure=pseudoknot");
				dispatchEvent(new PopStateEvent("popstate"));
			});
			await expect(names(page)).toHaveCount(2);
			await expect(tracks(page).locator("[data-track]")).toHaveCount(2);
			expect(wrong).toEqual([]);
		});
	});

	test("where no row has the values the line at the foot has them, and what the file calls a base is always there", async ({
		page,
	}) => {
		await opens(page, "tRNA-Phe&model=complex");
		const { x, y } = await placeOf(page, 8);
		await page.mouse.move(x, y);
		const hidden = readout(page).locator(".sr-only");
		await expect(hidden).toHaveText(/^ · SHAPE [\d.]+$/);
		await expect(hidden).not.toContainText("chain");
		await expect(readout(page)).toContainText("chain");
		const line = page.getByRole("separator", { name: "Height of the tracks" });
		await line.focus();
		await page.keyboard.press("Home");
		await expect(names(page)).toHaveCount(0);
		const there = await placeOf(page, 9);
		await page.mouse.move(there.x, there.y);
		await expect(readout(page)).toContainText(/9 · .*SHAPE/);
		await expect(hidden).toHaveCount(0);
	});

	test("the keyboard is never left without a place when a button has nothing more to lead to", async ({
		page,
	}) => {
		// All of them are there at once: with more height there is nothing to give back.
		await opens(page, "large&tracks=4");
		await expect(names(page)).toHaveCount(6);
		await page.getByRole("separator").focus();
		await page.keyboard.press("End");
		await expect(page.getByRole("separator")).toHaveAttribute(
			"aria-valuetext",
			"100 %",
		);
		await expect(names(page)).toHaveCount(6);
		await expect(
			pane(page).getByRole("button", { name: "Fewer tracks" }),
		).toHaveCount(0);

		await page.setViewportSize({ width: 1000, height: 560 });
		await opens(page, "large&tracks=9");
		const on = pane(page).getByRole("button", { name: /more tracks? below/ });
		const back = pane(page).getByRole("button", { name: /more tracks? above/ });
		await on.focus();
		for (let i = 0; i < 12 && (await on.count()) > 0; i++)
			await page.keyboard.press("Enter");
		await expect(back).toBeVisible();
		await expect(page.locator("body")).not.toBeFocused();
		await back.focus();
		for (let i = 0; i < 12 && (await back.count()) > 0; i++)
			await page.keyboard.press("Enter");
		await expect(back).toHaveCount(0);
		await expect(tracks(page)).toBeFocused();
	});

	test("in forced colours a name stands on the ground of the page", async ({
		page,
	}) => {
		await page.emulateMedia({ forcedColors: "active" });
		await opens(page, "RNA-001&theme=dark");
		const [fill, ground] = await tracks(page)
			.locator("[data-slot=parts-row] g rect")
			.first()
			.evaluate((one) => {
				const page = document.createElement("i");
				page.style.backgroundColor = "Canvas";
				document.body.append(page);
				const is = getComputedStyle(page).backgroundColor;
				page.remove();
				return [getComputedStyle(one).fill, is];
			});
		expect(fill).toBe(ground);
	});

	test("what is heard of a row is what stands beside it, and nothing selected leads nowhere", async ({
		page,
	}) => {
		await opens(page, "large");
		await tracks(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("1120-1130");
		await page.keyboard.press("Enter");
		await expect(tracks(page)).toBeFocused();
		await expect(selection(page)).toContainText("1120–1130");
		const [shape] = tracksOf(RECORDS.large);
		const mean = valueText(meanOf([[1120, 1130]], shape).mean ?? NaN);
		await page.keyboard.press("ArrowDown");
		await expect(said(page)).toContainText(`mean SHAPE ${mean}`);
		await expect(numbers(page).first()).toHaveText(mean);
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowDown");
		const value = valueAt(shape, 1131);
		await expect(said(page)).toContainText(
			`SHAPE ${value === undefined ? "not measured" : valueText(value)}`,
		);
		await expect(said(page)).not.toContainText("mean");

		const end = await boxOf(pane(page).locator("[data-slot=tracks-strip]"));
		await page.mouse.click(end.x + end.width / 2, end.y + 8);
		const there = (await inView(page)).join("");
		expect(RECORDS.large.sequence.indexOf(there.slice(1, 40))).toBeGreaterThan(
			400,
		);
		await page.getByRole("button", { name: "Clear" }).click();
		await expect(selection(page)).toHaveText("");
		expect((await inView(page)).join("")).toBe(there);
	});

	test("a view of all of it stays one when its pane gets narrower or wider", async ({
		page,
	}) => {
		await opens(page);
		await tracks(page).focus();
		await page.keyboard.press("ArrowRight");
		await page.setViewportSize({ width: 860, height: 800 });
		await expect(letters(page)).toHaveCount(72);
		const isWhole = async () => {
			const last = await boxOf(letters(page).last());
			const room = await boxOf(tracks(page));
			return last.x + last.width < room.x + room.width;
		};
		await expect.poll(isWhole).toBe(true);
		await opens(page, "large");
		const fit = pane(page).getByRole("button", { name: "Fit" });
		await fit.click();
		for (const width of [1300, 700]) {
			await page.setViewportSize({ width, height: 800 });
			await expect(fit).toHaveAttribute("aria-disabled", "true");
			await expect(pane(page).locator("[data-slot=tracks-strip]")).toHaveCount(
				0,
			);
			const right = async () => {
				const line = tracks(page).locator("[data-slot=parts-row] line");
				const { x, width: wide } = await boxOf(line);
				const room = await boxOf(tracks(page));
				return Math.round(room.x + room.width - x - wide);
			};
			// As far from the edge as it is at any width.
			await expect.poll(right).toBe(15);
		}
	});

	test("who has the keys on a short record sees as much of it in less room as anybody", async ({
		page,
	}) => {
		const narrows = async (isFocused: boolean) => {
			await page.setViewportSize({ width: 1000, height: 800 });
			await opens(page);
			if (isFocused) await tracks(page).focus();
			await page.setViewportSize({ width: 620, height: 800 });
			await expect
				.poll(async () => (await boxOf(tracks(page))).width)
				.toBeLessThan(600);
			await expect(
				pane(page).locator("[data-slot=tracks-strip]"),
			).toBeVisible();
			return (await inView(page)).join("");
		};
		const letters = await narrows(false);
		expect(letters.length).toBeGreaterThan(30);
		expect(await narrows(true)).toBe(letters);
	});

	test("held beyond the edge, a hand that shakes goes no faster than one that is still", async ({
		page,
	}) => {
		await opens(page, "huge");
		const { x, y, width } = await boxOf(tracks(page));
		const goes = async (moves: number) => {
			await page.mouse.move(x + width - 200, y + 60);
			await page.mouse.down();
			await page.mouse.move(x + width + 20, y + 60);
			const from = Date.now();
			for (let i = 0; i < moves; i++)
				await page.mouse.move(x + width + 20 + (i % 2), y + 60);
			const took = Date.now() - from;
			await page.mouse.up();
			const text = (await selection(page).textContent()) ?? "";
			const many = Number(/^(\d+) nt/.exec(text)?.[1]);
			return { many: many - 20, took };
		};
		const { many, took } = await goes(200);
		// Twelve pixels a step and two for each pixel beyond: some eight bases in the time of a step.
		expect(many).toBeLessThan((took / 60 + 4) * 9);
	});

	test("the wheel goes along over the names and the strip as well", async ({
		page,
	}) => {
		await opens(page, "large");
		const name = await boxOf(names(page).first());
		const strip = await boxOf(pane(page).locator("[data-slot=tracks-strip]"));
		for (const { x, y } of [
			{ x: name.x + 4, y: name.y + 4 },
			{ x: strip.x + strip.width / 2, y: strip.y + 8 },
		]) {
			const was = (await inView(page)).join("");
			await page.mouse.move(x, y);
			await page.mouse.wheel(0, 300);
			await expect
				.poll(async () => (await inView(page)).join(""))
				.not.toBe(was);
		}
	});

	test("a pixel at the end of a thin window is as much as a pixel of the strip", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 480, height: 700 });
		await opens(page, "huge");
		for (let i = 0; i < 3; i++)
			await pane(page).getByRole("button", { name: "Zoom in" }).click();
		const was = (await inView(page)).length;
		const at = await boxOf(pane(page).locator("[data-slot=tracks-window]"));
		const strip = await boxOf(pane(page).locator("[data-slot=tracks-strip]"));
		expect((was / 2982) * strip.width).toBeLessThan(3);
		const y = at.y + at.height / 2;
		const x = at.x + at.width + 4;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + 1, y);
		const each = 2982 / strip.width;
		await expect
			.poll(async () => (await inView(page)).length)
			.toBeGreaterThan(was + each - 3);
		expect((await inView(page)).length).toBeLessThan(was + each + 3);
		await page.mouse.up();
	});

	test("a pinch over the names keeps the beginning in its place, and one over the strip the middle", async ({
		page,
	}) => {
		await opens(page, "large");
		const strip = await boxOf(pane(page).locator("[data-slot=tracks-strip]"));
		await page.mouse.click(strip.x + strip.width / 2, strip.y + 8);
		const all = RECORDS.large.sequence;
		const ends = async () => {
			const seen = (await inView(page)).join("");
			const from = all.indexOf(seen.slice(0, 30));
			return [from, from + seen.length];
		};
		const pinches = async (x: number, y: number) => {
			await page.mouse.move(x, y);
			const was = await ends();
			await page.keyboard.down("Control");
			for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -60);
			await page.keyboard.up("Control");
			await expect
				.poll(async () => (await inView(page)).length)
				.toBeLessThan(was[1] - was[0] - 20);
			return { was, now: await ends() };
		};
		const name = await boxOf(names(page).first());
		const over = await pinches(name.x + 4, name.y + 4);
		expect(Math.abs(over.now[0] - over.was[0])).toBeLessThan(2);
		await pane(page).getByRole("button", { name: "Zoom out" }).click();
		const at = await pinches(strip.x + 20, strip.y + 8);
		const middle = ([from, to]: number[]) => (from + to) / 2;
		expect(Math.abs(middle(at.now) - middle(at.was))).toBeLessThan(2);
	});

	test("an end of the strip's window is taken where the pointer is, and does not jump to it", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 480, height: 700 });
		await opens(page, "huge");
		for (let i = 0; i < 3; i++)
			await pane(page).getByRole("button", { name: "Zoom in" }).click();
		const strip = await boxOf(pane(page).locator("[data-slot=tracks-strip]"));
		await page.mouse.click(strip.x + strip.width / 2, strip.y + 8);
		const was = (await inView(page)).length;
		const at = await boxOf(pane(page).locator("[data-slot=tracks-window]"));
		const y = at.y + at.height / 2;
		const each = 2982 / strip.width;
		for (const [from, by] of [
			[at.x - 4, -1],
			[at.x + at.width + 4, 1],
		]) {
			await page.mouse.move(from, y);
			await page.mouse.down();
			await page.mouse.move(from + by, y);
			await expect
				.poll(async () => (await inView(page)).length)
				.toBeGreaterThan(was + each - 3);
			expect((await inView(page)).length).toBeLessThan(was + each + 3);
			await page.mouse.move(from, y);
			await page.mouse.up();
			await expect
				.poll(async () => Math.abs((await inView(page)).length - was))
				.toBeLessThan(3);
		}
	});

	test("a drag that the system takes away is given up, a click moves nothing, and the rows are found again where they were", async ({
		page,
	}) => {
		await opens(page, "large&tracks=9");
		await drag(page, await placeOf(page, 20), await placeOf(page, 32));
		const was = "13 nt of lncRNA-7 (20–32)";
		await expect(selection(page)).toHaveText(was);
		const { x, y } = await placeOf(page, 40);
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + 100, y, { steps: 4 });
		await expect(selection(page)).toContainText("(40–");
		await tracks(page).dispatchEvent("pointercancel", { pointerId: 1 });
		await expect(selection(page)).toHaveText(was);
		await page.mouse.up();
		await expect(selection(page)).toHaveText(was);

		// The last one in sight: what comes next to it is not brought into sight for it.
		const before = (await inView(page)).join("");
		const last = await placeOf(page, before.length - 2);
		await page.mouse.click(last.x, last.y);
		await expect(selection(page)).toContainText(`${before.length - 2} of`);
		expect((await inView(page)).join("")).toBe(before);

		const room = await boxOf(pane(page));
		await page.mouse.move(room.x + 400, room.y + room.height - 30);
		await page.mouse.wheel(0, 200);
		await expect(names(page).nth(1)).toHaveAccessibleName(/^Feature/);
		const shown = await seenNames(page);
		const toggle = views(page).getByRole("button", { name: "Tracks" });
		await toggle.click();
		await toggle.click();
		expect(await seenNames(page)).toEqual(shown);
	});

	test("the row that the person is in is the bright one, of the pointer or else of the keys", async ({
		page,
	}) => {
		await opens(page);
		await tracks(page).focus();
		for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowDown");
		const bright = numbers(page).locator("b.text-chalk");
		await expect(bright).toHaveCount(1);
		const rowOf = async (name: string) => {
			const { y, height } = await boxOf(row(page, name));
			const box = await boxOf(bright);
			const middle = box.y + box.height / 2;
			return middle > y - 8 && middle < y + height + 8;
		};
		expect(await rowOf("SHAPE minus prediction")).toBe(true);
		const { x } = await placeOf(page, 45);
		const { y, height } = await boxOf(row(page, "SHAPE"));
		await page.mouse.move(x, y + height - 2);
		await expect.poll(() => rowOf("SHAPE")).toBe(true);
		// A key leads back to its own row, and in the row of the sequence it is none of them.
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowDown");
		await expect.poll(() => rowOf("SHAPE minus prediction")).toBe(true);
		const letter = await placeOf(page, 40);
		await page.mouse.move(letter.x, letter.y);
		await expect(bright).toHaveCount(0);
		// With the pointer in the drawing, and the keys no longer in use, it is none of them.
		await page.locator('circle[data-position="20"]').hover();
		await expect(readout(page)).toContainText("A20");
		await expect.poll(() => rowOf("SHAPE minus prediction")).toBe(true);
	});

	test("a drag selects along the sequence in every row, and is shown in the drawing while it goes on", async ({
		page,
	}) => {
		await opens(page);
		const [from, to] = [await placeOf(page, 35), await placeOf(page, 52)];
		await drag(page, from, to);
		await expect(selection(page)).toHaveText("18 nt of RNA-001 (35–52)");
		const { y, height } = await boxOf(row(page, "SHAPE minus prediction"));
		const low = y + height / 2;
		await page.mouse.move(to.x, low);
		await page.mouse.down();
		await page.mouse.move((await placeOf(page, 60)).x, low, { steps: 5 });
		await expect(page.locator("[data-slot=drawing-selection]")).toHaveCount(1);
		await expect(selection(page)).toHaveText("9 nt of RNA-001 (52–60)");
		// Escape takes back what was not let go yet.
		await page.keyboard.press("Escape");
		await expect(selection(page)).toHaveText("18 nt of RNA-001 (35–52)");
		await page.mouse.up();
		await expect(selection(page)).toHaveText("18 nt of RNA-001 (35–52)");
	});

	test("a click takes a base, Shift goes on from there, and Mod adds and takes out", async ({
		page,
	}) => {
		await opens(page);
		const click = async (position: number, modifier?: string) => {
			const { x, y } = await placeOf(page, position);
			if (modifier) await page.keyboard.down(modifier);
			await page.mouse.click(x, y);
			if (modifier) await page.keyboard.up(modifier);
		};
		await click(42);
		await expect(selection(page)).toHaveText("U42 of RNA-001");
		await click(46, "Shift");
		await expect(selection(page)).toHaveText("5 nt of RNA-001 (42–46)");
		await click(44, MOD);
		await expect(selection(page)).toHaveText(
			"4 nt of RNA-001: 42–43 and 45–46",
		);
		await click(10, MOD);
		await expect(selection(page)).toHaveText(
			"5 nt of RNA-001: 10, 42–43 and 45–46",
		);
		// One outline round each run of them, which covers none of the letters beside it.
		const outlines = tracks(page).locator("[data-slot=tracks-selection] rect");
		await expect(outlines).toHaveCount(3);
		const [one, next] = [
			await boxOf(outlines.first()),
			await boxOf(letters(page).nth(10)),
		];
		expect(one.x + one.width).toBeLessThan(next.x + 1);
	});

	test("a click on a stem takes both strands of it, and a double click on a base its stem or loop", async ({
		page,
	}) => {
		await opens(page);
		const stem = tracks(page).getByText("Stem 3", { exact: true });
		await stem.first().hover({ force: true });
		await expect(readout(page)).toContainText("Stem 3");
		const { x, y, width, height } = await boxOf(stem.first());
		await page.mouse.click(x + width / 2, y + height / 2);
		await expect(selection(page)).toHaveText(
			"Stem 3 of RNA-001: 34–41 and 53–60, 8 pairs",
		);
		await page.keyboard.down(MOD);
		const other = await boxOf(tracks(page).getByText("Stem 2").first());
		await page.mouse.click(other.x + 3, other.y + other.height / 2);
		await page.keyboard.up(MOD);
		await expect(selection(page)).toContainText("28 nt of RNA-001");
		const loop = await placeOf(page, 20);
		await page.mouse.dblclick(loop.x, loop.y);
		await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001");
	});

	test("what the pointer is on is marked in the other views, and the row that it is in comes first in the line", async ({
		page,
	}) => {
		await opens(page);
		const place = await placeOf(page, 45);
		await page.mouse.move(place.x, place.y);
		await expect(readout(page)).toHaveText(/^C45 · .* · SHAPE /);
		await expect(
			page.locator("[data-view='2D'] [data-slot=pointed]"),
		).toHaveCount(1);
		const { y, height } = await boxOf(row(page, "SHAPE minus prediction"));
		await page.mouse.move(place.x, y + height / 2);
		await expect(readout(page)).toHaveText(
			/^C45 · .*SHAPE minus prediction .* · SHAPE /,
		);
		// And the other way round.
		await page.locator('circle[data-position="20"]').hover();
		await expect(readout(page)).toContainText("A20");
		const mark = tracks(page).locator("[data-slot=tracks-pointed]");
		await expect(mark).toHaveCount(1);
		const box = await boxOf(mark);
		const middle = box.x + box.width / 2;
		expect(Math.abs(middle - (await placeOf(page, 20)).x)).toBeLessThan(1);
	});

	test("with the keys: along the sequence, to the track below, and what is not there is said", async ({
		page,
	}) => {
		await opens(page);
		await tracks(page).focus();
		const cursor = tracks(page).locator("[data-slot=tracks-cursor]");
		await page.keyboard.press("ArrowRight");
		await expect(readout(page)).toHaveText(/^G2 · .* · SHAPE [\d.]+$/);
		await expect(cursor).toHaveCount(1);
		const atFirst = await boxOf(cursor);
		await page.keyboard.press("ArrowDown");
		await expect(readout(page)).toHaveText(/^G2 · .* · SHAPE [\d.]+$/);
		await page.keyboard.press("ArrowDown");
		await expect(readout(page)).toHaveText(
			/^G2 · .* · SHAPE minus prediction −?[\d.]+ · SHAPE [\d.]+$/,
		);
		expect((await boxOf(cursor)).y).toBeGreaterThan(atFirst.y + 40);
		await page.keyboard.press("ArrowDown");
		await expect(said(page)).toContainText("This is the last track");
		for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowUp");
		await expect(said(page)).toContainText("This is the first row");
		await page.keyboard.press("Shift+ArrowRight");
		await expect(selection(page)).toHaveText("2 nt of RNA-001 (2–3)");
		await page.keyboard.press("s");
		await expect(selection(page)).toContainText("Stem 1 of RNA-001");
		await page.keyboard.press("Escape");
		await expect(selection(page)).toHaveText("");
	});

	test("a long record: the wheel goes along it, a pinch stays at the pointer, and Fit shows all of it", async ({
		page,
	}) => {
		await opens(page, "large");
		const all = RECORDS.large.sequence;
		const first = (await inView(page)).join("");
		expect(all.startsWith(first)).toBe(true);
		const { x, y } = await placeOf(page, 20);
		await page.mouse.move(x, y);
		await expect(readout(page)).toContainText(`${all[19]}20 `);
		// A mouse has one wheel.
		await page.mouse.wheel(0, 400);
		await expect(readout(page)).toContainText(`${all[59]}60 `);
		await page.mouse.wheel(-200, 0);
		await expect(readout(page)).toContainText(`${all[39]}40 `);
		await page.keyboard.down("Control");
		await page.mouse.wheel(0, -60);
		await page.mouse.wheel(0, -60);
		await page.keyboard.up("Control");
		await expect(readout(page)).toContainText(`${all[39]}40 `);
		expect((await inView(page)).length).toBeLessThan(first.length);
		const strip = pane(page).locator("[data-slot=tracks-strip]");
		await expect(strip).toBeVisible();
		await pane(page).getByRole("button", { name: "Fit" }).click();
		await expect(strip).toHaveCount(0);
		await expect(letters(page)).toHaveCount(0);
		await expect(
			pane(page).getByRole("button", { name: "Zoom out" }),
		).toHaveAttribute("aria-disabled", "true");
	});

	test("the strip says which part is shown: its window is moved, and made longer at its ends", async ({
		page,
	}) => {
		await opens(page, "large");
		const all = RECORDS.large.sequence;
		const strip = pane(page).locator("[data-slot=tracks-strip]");
		const window = pane(page).locator("[data-slot=tracks-window]");
		const whole = await boxOf(strip);
		const at = await boxOf(window);
		const middle = whole.y + whole.height / 2;
		const many = (await inView(page)).length;
		expect(at.width / whole.width).toBeCloseTo(many / all.length, 2);
		await drag(
			page,
			{ x: at.x + at.width / 2, y: middle },
			{ x: whole.x + whole.width, y: middle },
		);
		expect(all.endsWith((await inView(page)).slice(-20).join(""))).toBe(true);
		// A press beside it leads there.
		await page.mouse.click(whole.x + whole.width / 2, middle);
		const there = all.indexOf((await inView(page)).slice(1, 30).join(""));
		expect(Math.abs(there + many / 2 - all.length / 2)).toBeLessThan(8);
		const now = await boxOf(window);
		await page.mouse.move(now.x, middle);
		await expect(strip).toHaveCSS("cursor", "ew-resize");
		await drag(
			page,
			{ x: now.x, y: middle },
			{ x: now.x - now.width, y: middle },
		);
		const longer = await boxOf(window);
		expect(longer.width / now.width).toBeCloseTo(2, 1);
		expect(longer.x + longer.width).toBeCloseTo(now.x + now.width, -1);
		// It is for the pointer alone: whoever has the keys keeps them.
		await expect(page.locator(":focus")).toHaveCount(0);
	});

	test("what is selected elsewhere, or gone to, comes into sight, and a drag goes on beyond the edge", async ({
		page,
	}) => {
		await opens(page, "large");
		const all = RECORDS.large.sequence;
		await tracks(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("600-620");
		await page.keyboard.press("Enter");
		await expect(tracks(page)).toBeFocused();
		await expect
			.poll(async () => (await inView(page)).join(""))
			.toContain(all.slice(599, 620));
		const { x, y, width } = await boxOf(tracks(page));
		await page.mouse.move(x + width - 200, y + 60);
		await page.mouse.down();
		await page.mouse.move(x + width + 20, y + 60, { steps: 6 });
		await expect
			.poll(async () => (await inView(page)).join(""))
			.not.toContain(all.slice(599, 620));
		await page.mouse.up();
		const text = (await selection(page).textContent()) ?? "";
		expect(Number(/^(\d+) nt/.exec(text)?.[1])).toBeGreaterThan(30);
	});

	/** The names that are seen: of rows that are whole and inside the pane. */
	const seenNames = async (page: Page) => {
		const room = await boxOf(pane(page));
		const all = await names(page).all();
		for (const one of all) {
			const { y, height } = await boxOf(one);
			expect(y).toBeGreaterThan(room.y);
			expect(y + height).toBeLessThanOrEqual(room.y + room.height);
		}
		return names(page).evaluateAll((all) =>
			all.map((one) => one.getAttribute("aria-label") ?? ""),
		);
	};

	test("gone to a part of the model that is no base, the tracks show the base nearest to it, also where something was selected", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 620, height: 800 });
		const goes = async (...places: string[]) => {
			await opens(page, "RNA-001&model=bound");
			for (const place of places) {
				await tracks(page).focus();
				await page.keyboard.press("g");
				await page.keyboard.type(place);
				await page.keyboard.press("Enter");
				await expect(page.getByPlaceholder(/35-52/)).toHaveCount(0);
			}
			return (await inView(page)).join("");
		};
		const end = await goes("70");
		const there = await goes("70", "BNZ");
		await expect(selection(page)).toContainText("BNZ");
		// The next key goes on from that base, and nothing has to move for it.
		await page.keyboard.press("ArrowRight");
		await expect(readout(page)).toHaveText(/^[ACGU]\d+ /);
		const [, at] =
			/^.(\d+)/.exec((await readout(page).textContent()) ?? "") ?? [];
		const from = RECORDS["RNA-001"].sequence.indexOf(there);
		expect(Number(at)).toBeGreaterThan(from);
		expect(Number(at)).toBeLessThan(from + there.length);
		expect(there).not.toBe(end);
		expect(there).not.toBe(end);
	});

	test("more tracks than there is room for: they keep their order, what paints the bases is always there, and the others are a press away", async ({
		page,
	}) => {
		await opens(page, "large&tracks=9");
		const all = [
			"SHAPE",
			"SHAPE minus prediction",
			...Array.from({ length: 9 }, (_, i) => `Feature ${731 * (i + 1)}`),
		];
		const more = pane(page).getByRole("button", {
			name: /^\d+ more tracks? below$/,
		});
		const fewer = pane(page).getByRole("button", { name: "Fewer tracks" });
		const few = (await seenNames(page)).length;
		expect(few).toBeLessThan(11);
		expect(await seenNames(page)).toEqual(all.slice(0, few));
		// What the button says and what is seen are all of them.
		await expect(more).toHaveText(`${11 - few} more`);
		// One that is pressed stays under the pointer.
		const third = names(page).nth(2);
		const at = await boxOf(third);
		await third.click();
		await expect(third).toHaveAttribute("aria-pressed", "true");
		await expect(third).toHaveAccessibleName(all[2]);
		expect(await boxOf(third)).toEqual(at);
		expect(await seenNames(page)).toEqual(all.slice(0, few));
		// Passed by, it stays at the top.
		const { x, y } = await boxOf(tracks(page));
		await page.mouse.move(x + 300, y + 120);
		await page.mouse.wheel(0, 900);
		await expect
			.poll(() => seenNames(page))
			.toEqual([all[2], ...all.slice(12 - few)]);
		// And where it is still to come, at the bottom.
		await names(page).last().click();
		await page.mouse.move(x + 300, y + 120);
		await page.mouse.wheel(0, -900);
		await expect
			.poll(() => seenNames(page))
			.toEqual([...all.slice(0, few - 1), all[10]]);
		const before = await boxOf(pane(page));
		await more.click();
		const after = await boxOf(pane(page));
		expect(after.height).toBeGreaterThan(before.height + 100);
		// Where they do not all fit even so, the next press leads on, and says so until the last one is there.
		const met = new Set(await seenNames(page));
		while (await more.isVisible()) {
			const count = Number(/\d+/.exec((await more.textContent()) ?? "")?.[0]);
			expect(count).toBeLessThan(11 - few);
			await more.click();
			for (const name of await seenNames(page)) met.add(name);
		}
		expect(met).toEqual(new Set(all));
		await expect(fewer).toHaveText("");
		await fewer.click();
		expect((await boxOf(pane(page))).height).toBe(before.height);
		await expect(more).toHaveText(`${11 - few} more`);
		// The keys go through all of them in their order.
		await tracks(page).focus();
		for (const name of all) {
			await page.keyboard.press("ArrowDown");
			await expect(said(page)).toContainText(`${name} `);
			expect(await seenNames(page)).toContain(name);
			await expect(
				tracks(page).locator("[data-slot=tracks-cursor]"),
			).toHaveCount(1);
		}
	});

	test("where the tracks cannot have more room the button leads through them", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1000, height: 420 });
		await page.goto("/?structure=large&tracks=9");
		await views(page).getByRole("button", { name: "Tracks" }).click();
		const more = pane(page).getByRole("button", {
			name: /^\d+ more tracks? below$/,
		});
		const before = Number(/\d+/.exec((await more.textContent()) ?? "")?.[0]);
		const first = await seenNames(page);
		expect(first.length).toBeGreaterThan(1);
		const met = [...first];
		while (await more.isVisible()) {
			await more.click();
			const [painter, ...others] = await seenNames(page);
			expect(painter).toBe("SHAPE");
			for (const name of others) if (!met.includes(name)) met.push(name);
		}
		expect(met).toHaveLength(first.length + before);
		// At the end there is nothing more to come, and all of the others are above.
		const above = pane(page).getByRole("button", {
			name: /^\d+ more tracks? above$/,
		});
		await expect(above).toHaveText(`${before} more`);
		const again = new Set<string>();
		while (await above.isVisible()) {
			const [now, later] = await Promise.all(
				[above, more].map(async (one) =>
					(await one.count())
						? Number.parseInt((await one.textContent()) ?? "", 10)
						: 0,
				),
			);
			expect(now + later).toBe(before);
			for (const name of await seenNames(page)) again.add(name);
			await above.click();
		}
		for (const name of await seenNames(page)) again.add(name);
		expect(again).toEqual(new Set(met));
		expect(await seenNames(page)).toEqual(first);
		await expect(more).toHaveText(`${before} more`);
	});

	test("where a track is always there, a line says that others are between it and the next one", async ({
		page,
	}) => {
		await opens(page, "large&tracks=9");
		const gap = pane(page).locator("[data-slot=tracks-break]");
		await expect(names(page).first()).toBeVisible();
		await expect(gap).toHaveCount(0);
		const { x, y } = await boxOf(tracks(page));
		await page.mouse.move(x + 300, y + 120);
		await page.mouse.wheel(0, 900);
		await expect(names(page).last()).toHaveAccessibleName("Feature 6579");
		await expect(gap).toHaveCount(1);
		const between = async (i: number) => {
			const [line, over, under] = await Promise.all([
				boxOf(gap),
				boxOf(names(page).nth(i - 1)),
				boxOf(names(page).nth(i)),
			]);
			expect(line.y).toBeGreaterThan(over.y + over.height);
			expect(line.y).toBeLessThan(under.y);
		};
		await between(1);
		await names(page).last().click();
		await page.mouse.move(x + 300, y + 120);
		await page.mouse.wheel(0, -900);
		await expect(names(page).first()).toHaveAccessibleName("SHAPE");
		await expect(gap).toHaveCount(1);
		await between((await names(page).count()) - 1);
	});

	test("without room for a single track all of them are said to be there", async ({
		page,
	}) => {
		await opens(page, "large&tracks=9");
		const line = page.getByRole("separator", { name: "Height of the tracks" });
		await line.focus();
		await page.keyboard.press("Home");
		await expect(names(page)).toHaveCount(0);
		await expect(
			pane(page).getByRole("button", { name: "11 more tracks below" }),
		).toBeVisible();
	});

	test("pointing at a stem tells what is measured along it, whatever the keyboard is on", async ({
		page,
	}) => {
		await opens(page);
		const mean = pane(page).locator("[data-slot=tracks-mean]");
		const here = tracksOf(RECORDS["RNA-001"]);
		const over = (...ranges: [number, number][]) =>
			here.map((track) => valueText(meanOf(ranges, track).mean ?? Number.NaN));
		const { x, y } = await placeOf(page, 23);
		await page.mouse.click(x, y);
		await page.keyboard.press("Escape");
		await page.keyboard.press("ArrowRight");
		const values = here.map((track) => valueAt(track, 24));
		await page.mouse.move(2, 2);
		await expect(numbers(page)).toHaveText(
			values.map((value) => (value === undefined ? "–" : valueText(value))),
		);
		await expect(mean).toHaveCount(0);
		// Its name stands along its first strand.
		const stem = await boxOf(
			tracks(page).locator("[data-slot=parts-row]").getByText("Stem 1").first(),
		);
		await page.mouse.move(stem.x + 4, stem.y + stem.height / 2);
		await expect(readout(page)).toContainText("Stem 1");
		await expect(numbers(page)).toHaveText(over([1, 7], [66, 72]));
		await expect(mean).toHaveText("mean");
		// And where it is pointed at in the drawing.
		await page.mouse.move(2, 2);
		await expect(mean).toHaveCount(0);
		await page
			.locator("[data-view='2D']")
			.getByText("Stem 1", { exact: true })
			.hover();
		await expect(numbers(page)).toHaveText(over([1, 7], [66, 72]));
		await expect(mean).toHaveText("mean");
		// Of a base it is the value, and no mean.
		await page.mouse.move(x, y);
		await expect(numbers(page)).toHaveText(["0.891", "0.647"]);
		await expect(mean).toHaveCount(0);
	});

	test("pointing at the whole record in the strip tells the base there, and marks it in the drawing", async ({
		page,
	}) => {
		await opens(page, "large");
		const strip = pane(page).locator("[data-slot=tracks-strip]");
		const { x, y, width, height } = await boxOf(strip);
		await page.mouse.move(x + width * 0.75, y + height / 2);
		await expect(readout(page)).toHaveText(/^[ACGU]\d+ · /);
		const base = Number(
			/\d+/.exec((await readout(page).textContent()) ?? "")?.[0],
		);
		expect(Math.abs(base - 1190 * 0.75)).toBeLessThan(4);
		const mark = await boxOf(strip.locator("[data-slot=strip-pointed]"));
		expect(Math.abs(mark.x - (x + width * 0.75))).toBeLessThan(5);
		const [shape] = tracksOf(RECORDS.large);
		await expect(numbers(page).first()).toHaveText(
			valueText(valueAt(shape, base) ?? Number.NaN),
		);
		// Where several bases share a place it is the one whose value is drawn there.
		const beside: number[] = [];
		for (let i = 0; i < 12; i++) {
			const at = Math.floor(width * 0.3) + 7 * i;
			const under = Math.floor((at / width) * 1190) + 1;
			await page.mouse.move(x + at, y + height / 2);
			await expect
				.poll(async () =>
					Math.abs(
						Number(/\d+/.exec((await readout(page).textContent()) ?? "")?.[0]) -
							under,
					),
				)
				.toBeLessThan(3);
			const told = (await readout(page).textContent()) ?? "";
			beside.push(Number(/\d+/.exec(told)?.[0]) - under);
		}
		expect(beside.some((by) => by !== 0)).toBe(true);
		// Straight out of the pane nothing is pointed at any more.
		await page.mouse.move(x + width * 0.3, y - 30);
		await expect(readout(page)).toHaveText("");
		// Nor while it is held.
		await page.mouse.move(x + width * 0.75, y + height / 2);
		await expect(readout(page)).not.toHaveText("");
		await page.mouse.down();
		await expect(readout(page)).toHaveText("");
		await page.mouse.up();
	});

	test("beside a row stand the ends of its scale, and the value of the bases that the person is on, in every view", async ({
		page,
	}) => {
		await opens(page);
		const tracksHere = tracksOf(RECORDS["RNA-001"]);
		const valuesAt = (...positions: number[]) =>
			tracksHere.map((track) => {
				const values = positions.flatMap((at) => valueAt(track, at) ?? []);
				return valueText(
					values.reduce((sum, value) => sum + value, 0) / values.length,
				);
			});
		// Each at its own end: that the other one is nothing the line says.
		await expect(numbers(page)).toHaveText(["1", "1−1"]);
		const at = await boxOf(numbers(page).first().locator("span"));
		const bars = await boxOf(
			row(page, "SHAPE").locator("[data-slot=bars]").first(),
		);
		expect(
			Math.abs(at.y + at.height / 2 - (bars.y + bars.height - 32)),
		).toBeLessThan(2);
		const { x, y } = await placeOf(page, 23);
		await page.mouse.move(x, y);
		await expect(numbers(page)).toHaveText(["0.891", "0.647"]);
		const bright = (i: number) =>
			numbers(page)
				.nth(i)
				.locator("b")
				.evaluate((b) => getComputedStyle(b).color);
		expect(await bright(0)).toBe(await bright(1));
		const { y: low, height } = await boxOf(row(page, "SHAPE minus prediction"));
		await page.mouse.move(x, low + height / 2);
		await expect
			.poll(async () => (await bright(0)) === (await bright(1)))
			.toBe(false);
		await page.locator('circle[data-position="12"]').hover();
		await expect(numbers(page)).toHaveText(["–", "–"]);
		await page.mouse.move(2, 2);
		await expect(numbers(page)).toHaveText(["1", "1−1"]);
		await tracks(page).focus();
		await page.keyboard.press("ArrowRight");
		await expect(numbers(page)).toHaveText(valuesAt(2));
		// Of what is selected the mean stays there when the pointer goes.
		await page.keyboard.press("Shift+ArrowRight");
		await expect(numbers(page)).toHaveText(valuesAt(2, 3));
		// Who goes on from there with the keys is on one base again.
		await page.keyboard.press("ArrowRight");
		await expect(numbers(page)).toHaveText(valuesAt(4));
		await page.mouse.click(x, y);
		await page.mouse.move(2, 2);
		await expect(numbers(page)).toHaveText(valuesAt(23));
		const mean = pane(page).locator("[data-slot=tracks-mean]");
		await expect(mean).toHaveCount(0);
		const to = await placeOf(page, 26);
		await drag(page, { x, y }, to);
		await page.mouse.move(2, 2);
		await expect(numbers(page)).toHaveText(valuesAt(23, 24, 25, 26));
		await expect(mean).toHaveText("mean");
		await expect(page.locator("[data-slot=mean]")).toHaveText(
			`mean SHAPE ${valuesAt(23, 24, 25, 26)[0]}`,
		);
	});

	test("what stands beside the rows is not seen a second time at the foot", async ({
		page,
	}) => {
		await opens(page);
		const { x, y } = await placeOf(page, 23);
		await page.mouse.move(x, y);
		await expect(readout(page)).toHaveText(/^G23 · .* · SHAPE 0\.891$/);
		const value = readout(page).getByText("SHAPE 0.891");
		expect((await boxOf(value)).width).toBeLessThan(2);
		await views(page).getByRole("button", { name: "Tracks" }).click();
		await page.locator('circle[data-position="23"]').hover();
		await expect(readout(page)).toHaveText(/^G23 · .* · SHAPE 0\.891$/);
		expect((await boxOf(value)).width).toBeGreaterThan(50);
	});

	test("where several bases share a column, the value that is told is the one that is drawn there", async ({
		page,
	}) => {
		await opens(page, "large");
		await pane(page).getByRole("button", { name: "Fit" }).click();
		const [shape] = tracksOf(RECORDS.large);
		// The mean has the colours of the scale, and the highest value behind it none.
		const coloursOf = (slot: string) =>
			row(page, "SHAPE")
				.locator(`[data-slot=${slot}] path`)
				.evaluateAll((all) => [
					...new Set(all.map((one) => one.getAttribute("fill"))),
				]);
		expect(await coloursOf("peaks")).toEqual(["var(--outline)"]);
		expect((await coloursOf("bars")).length).toBeGreaterThan(3);
		const box = await boxOf(row(page, "SHAPE"));
		const plot = await tracks(page).evaluate((at) => {
			const line = at.querySelector("[data-slot=parts-row] line");
			const { left, width } = (line as Element).getBoundingClientRect();
			return { left, width: width + 1 };
		});
		const columns = columnsOf(
			{ cell: plot.width / 1190, before: 0 },
			{ length: 1190, width: plot.width },
		);
		expect(columns[0].to).toBeGreaterThan(1);
		// It is not always the one that lies under the pointer.
		const others = columns.filter(
			(column) =>
				peakOf(shape, column)?.position !==
				positionAt(
					{ cell: plot.width / 1190, before: 0 },
					{ length: 1190, width: plot.width },
					column.x + 0.5,
				),
		);
		for (const column of [columns[40], others[20], others[90]]) {
			const peak = peakOf(shape, column);
			await page.mouse.move(plot.left + column.x + 0.5, box.y + box.height / 2);
			await expect(readout(page)).toContainText(`${peak?.position} `);
			await expect(numbers(page).first()).toHaveText(
				valueText(peak?.value ?? Number.NaN),
			);
		}
		await expect(page.locator("[data-slot=tracks-pointed]")).toHaveCount(1);
		// A bar is as high as their mean, and the highest of them a fainter one behind it.
		const heights = async (slot: string) => {
			const all = await row(page, "SHAPE")
				.locator(`[data-slot=${slot}] path`)
				.evaluateAll((all) => all.map((path) => path.getAttribute("d") ?? ""));
			return new Map(
				all
					.flatMap((d) => [...d.matchAll(/M([\d.]+) [\d.]+h[\d.]+v([\d.]+)/g)])
					.map((one) => [Number(one[1]), Number(one[2])]),
			);
		};
		const [bars, peaks] = [await heights("bars"), await heights("peaks")];
		const column = others[20];
		const peak = peakOf(shape, column);
		expect(peaks.get(column.x)).toBeCloseTo((peak?.value ?? 0) * 31, 1);
		expect(bars.get(column.x)).toBeCloseTo((peak?.mean ?? 0) * 31, 1);
		expect(bars.get(column.x)).toBeLessThan(peaks.get(column.x) ?? 0);
	});

	test("the name of a track colours by it, and the keys stay where they are", async ({
		page,
	}) => {
		await opens(page);
		await tracks(page).focus();
		const colours = (name: string) =>
			row(page, name)
				.locator("path")
				.evaluateAll(
					(all) =>
						all
							.map((path) => path.getAttribute("fill"))
							.filter((fill) => !fill?.startsWith("var")).length,
				);
		expect(await colours("SHAPE")).toBeGreaterThan(5);
		expect(await colours("SHAPE minus prediction")).toBe(0);
		await names(page).last().click();
		await expect(
			page.getByRole("button", { name: "Colour by SHAPE minus prediction" }),
		).toBeVisible();
		await expect(names(page).last()).toHaveAttribute("aria-pressed", "true");
		await expect(names(page).first()).toHaveAttribute("aria-pressed", "false");
		await expect(tracks(page)).toBeFocused();
		await expect.poll(() => colours("SHAPE")).toBe(0);
		expect(await colours("SHAPE minus prediction")).toBeGreaterThan(5);
		// Dragged over, they are no text that would be copied in the place of the sequence.
		const { x, y } = await boxOf(numbers(page).first());
		await drag(page, { x, y: y + 4 }, { x: x - 60, y: y + 60 });
		expect(await page.evaluate(() => `${getSelection()}`)).toBe("");
	});

	test("what was said of a key goes once the pointer is on a base", async ({
		page,
	}) => {
		await opens(page);
		await tracks(page).focus();
		await page.keyboard.press("End");
		await page.keyboard.press("ArrowRight");
		await expect(readout(page)).toHaveText("U72 is the last base");
		const { x, y } = await placeOf(page, 30);
		await page.mouse.move(x, y);
		await expect(readout(page)).toContainText("30 · ");
		// That a button can do no more is seen on the button.
		await page.keyboard.press("-");
		await expect(said(page)).toContainText("It does not get any smaller");
		await expect(readout(page)).not.toContainText("smaller");
	});

	test("each of the views can be closed from its button, the last one not", async ({
		page,
	}) => {
		await opens(page);
		const toggle = (name: string) =>
			views(page).getByRole("button", { name, exact: true });
		const full = await boxOf(page.locator("[data-view='2D']"));
		await toggle("Tracks").click();
		await expect(pane(page)).toHaveCount(0);
		await expect(page.getByRole("separator")).toHaveCount(0);
		expect(
			(await boxOf(page.locator("[data-view='2D']"))).height,
		).toBeGreaterThan(full.height + 100);
		await toggle("2D").click();
		await expect(said(page)).toContainText("One view stays open");
		await expect(toggle("2D")).toHaveAttribute("aria-pressed", "true");
		await toggle("Tracks").click();
		await toggle("2D").click();
		await expect(page.locator("[data-view]")).toHaveCount(1);
		// Alone they have all of the room, and the bars are the higher for it.
		expect((await boxOf(pane(page))).height).toBeGreaterThan(500);
		await expect
			.poll(async () => (await boxOf(row(page, "SHAPE"))).height)
			.toBeGreaterThan(150);
		await toggle("Tracks").click();
		await expect(pane(page)).toHaveCount(1);
	});

	test("T brings all that is selected into sight, also what was dragged over just now", async ({
		page,
	}) => {
		await opens(page, "large");
		const all = RECORDS.large.sequence;
		const shows = async (from: number, to: number) =>
			expect
				.poll(async () => (await inView(page)).join(""))
				.toContain(all.slice(from - 1, to));
		await drag(page, await placeOf(page, 20), await placeOf(page, 32));
		await expect(selection(page)).toHaveText("13 nt of lncRNA-7 (20–32)");
		await tracks(page).focus();
		await page.keyboard.press("End");
		await shows(1150, 1190);
		await page.keyboard.press("t");
		await shows(20, 32);
		// Smaller than it can be read it gets larger.
		await page.keyboard.press("0");
		await expect(letters(page)).toHaveCount(0);
		await page.keyboard.press("t");
		await shows(20, 32);
	});

	test("Go to selection leads to all of it, in the drawing too", async ({
		page,
	}) => {
		await opens(page, "large");
		await tracks(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type("324-490");
		await page.keyboard.press("Enter");
		await expect(tracks(page)).toBeFocused();
		// The keyboard is on one end of it then, and not on all of it.
		await page.keyboard.press("Shift+ArrowLeft");
		await expect(selection(page)).toContainText("168 nt");
		const drawing = page.locator("[data-slot=structure-drawing]");
		await page
			.locator("[data-view='2D']")
			.getByRole("button", { name: "Zoom in" })
			.click({ clickCount: 3 });
		await tracks(page).focus();
		await page.keyboard.press("t");
		const isIn = async () => {
			const [all, room] = [
				await boxOf(page.locator("[data-slot=drawing-selection]")),
				await boxOf(drawing),
			];
			return (
				all.x >= room.x &&
				all.y >= room.y &&
				all.x + all.width <= room.x + room.width &&
				all.y + all.height <= room.y + room.height
			);
		};
		await expect.poll(isIn).toBe(true);
	});

	test("a base far away is marked in the strip, and comes to the middle when it is taken", async ({
		page,
	}) => {
		await opens(page, "large");
		const mark = pane(page).locator("[data-slot=strip-pointed]");
		const strip = await boxOf(pane(page).locator("[data-slot=tracks-strip]"));
		await expect(mark).toHaveCount(0);
		const far = page.locator('circle[data-position="652"]');
		await far.hover();
		await expect(mark).toHaveCount(1);
		const { x } = await boxOf(mark);
		expect(Math.abs((x - strip.x) / strip.width - 651 / 1190)).toBeLessThan(
			0.002,
		);
		await far.click();
		await expect
			.poll(async () => (await inView(page)).join(""))
			.toContain(RECORDS.large.sequence.slice(640, 664));
		await expect(mark).toHaveCount(0);
		const all = await inView(page);
		const at = all.join("").indexOf(RECORDS.large.sequence.slice(640, 664));
		expect(Math.abs(at + 11 - all.length / 2)).toBeLessThan(3);
	});

	test("with the buttons it gets larger round what is selected, and else round the middle", async ({
		page,
	}) => {
		await opens(page, "large");
		const larger = pane(page).getByRole("button", { name: "Zoom in" });
		const fit = pane(page).getByRole("button", { name: "Fit" });
		const sequence = RECORDS.large.sequence;
		const first = async () =>
			sequence.indexOf((await inView(page)).slice(1, 30).join("")) + 1;
		await fit.click();
		await expect(fit).toHaveAttribute("aria-disabled", "true");
		for (let i = 0; i < 8; i++) await larger.click();
		await expect.poll(first).toBeGreaterThan(500);
		await expect(fit).not.toHaveAttribute("aria-disabled");
		await opens(page, "large");
		const place = await boxOf(letters(page).nth(19));
		await page.mouse.click(place.x + 3, place.y + 5);
		await expect(selection(page)).toContainText("20 of lncRNA-7");
		await fit.click();
		for (let i = 0; i < 8; i++) await larger.click();
		await expect.poll(async () => (await first()) < 21).toBe(true);
	});

	test("where the window of the strip is thin it is moved all the same, and its ends are beside it", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 480, height: 700 });
		await opens(page, "large");
		const window = pane(page).locator("[data-slot=tracks-window]");
		const strip = pane(page).locator("[data-slot=tracks-strip]");
		const at = await boxOf(window);
		expect(at.width).toBeLessThan(13);
		const y = at.y + at.height / 2;
		const [begin] = [(await inView(page)).length];
		for (const beside of [3, at.width - 3]) {
			const now = await boxOf(window);
			await page.mouse.move(now.x + beside, y);
			await expect(strip).toHaveCSS("cursor", "grab");
			await drag(page, { x: now.x + beside, y }, { x: now.x + beside + 60, y });
			const next = await boxOf(window);
			expect(next.x - now.x).toBeCloseTo(60, 0);
			expect(next.width).toBeCloseTo(at.width, 0);
			expect(Math.abs((await inView(page)).length - begin)).toBeLessThan(2);
		}
		const now = await boxOf(window);
		await page.mouse.move(now.x + now.width + 4, y);
		await expect(strip).toHaveCSS("cursor", "ew-resize");
	});

	test("where there is little room a name keeps its number", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 480, height: 420 });
		await page.goto("/?structure=large&tracks=9");
		await views(page).getByRole("button", { name: "Tracks" }).click();
		const { x, y } = await placeOf(page, 12);
		await page.mouse.move(x, y);
		const name = names(page).nth(2);
		await expect(name).toHaveAccessibleName(/^Feature \d+$/);
		const number = name.locator("span").last();
		await expect(number).toHaveText(/^\d+$/);
		const [inner, outer] = [await boxOf(number), await boxOf(name)];
		expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
		const box = await boxOf(numbers(page).nth(2));
		expect(outer.x + outer.width).toBeLessThan(box.x + 1);
	});

	test("with Shift a stem is the end of a run, and Mod takes it out again", async ({
		page,
	}) => {
		await opens(page);
		const base = await placeOf(page, 20);
		await page.mouse.click(base.x, base.y);
		const stem = await boxOf(
			tracks(page).getByText("Stem 3", { exact: true }).first(),
		);
		const clicks = async (modifier: string) => {
			await page.keyboard.down(modifier);
			await page.mouse.click(stem.x + 8, stem.y + stem.height / 2);
			await page.keyboard.up(modifier);
		};
		await clicks("Shift");
		await expect(selection(page)).toHaveText("22 nt of RNA-001 (20–41)");
		await page.mouse.click(base.x, base.y);
		await clicks(MOD);
		await expect(selection(page)).toHaveText(
			"17 nt of RNA-001: 20, 34–41 and 53–60",
		);
		await clicks(MOD);
		await expect(selection(page)).toHaveText(/^.20 of RNA-001$/);
		// What was taken out is not where the next run begins.
		const end = await placeOf(page, 25);
		await page.keyboard.down("Shift");
		await page.mouse.click(end.x, end.y);
		await page.keyboard.up("Shift");
		await expect(selection(page)).toHaveText("6 nt of RNA-001 (20–25)");
	});

	test("a drag may begin beside the line, and a press that slips means what it was on", async ({
		page,
	}) => {
		await opens(page, "one");
		const { x, y, width, height } = await boxOf(tracks(page));
		await drag(
			page,
			{ x: x + width - 30, y: y + 50 },
			{ x: x + 200, y: y + 50 },
		);
		await expect(selection(page)).toHaveText("Unpaired of One: 1, 1 nt");
		await page.mouse.click(x + width - 30, y + height - 4);
		await expect(selection(page)).toHaveText("Unpaired of One: 1, 1 nt");
		await opens(page, "large");
		await pane(page).getByRole("button", { name: "Fit" }).click();
		const box = await boxOf(row(page, "SHAPE"));
		await page.mouse.move(box.x + 300, box.y + 10);
		const on = /\d+/.exec((await readout(page).textContent()) ?? "")?.[0];
		await page.mouse.down();
		await page.mouse.move(box.x + 303, box.y + 10);
		await page.mouse.up();
		await expect(selection(page)).toHaveText(
			new RegExp(`^[ACGU]${on} of lncRNA-7$`),
		);
	});

	test("the keys move and enlarge what is shown, where the person is", async ({
		page,
	}) => {
		await opens(page, "large");
		const all = RECORDS.large.sequence;
		const first = async () =>
			all.indexOf((await inView(page)).slice(1, 40).join("")) + 1;
		await tracks(page).focus();
		await page.keyboard.press("Alt+ArrowRight");
		await page.keyboard.press("Alt+ArrowRight");
		await expect(said(page)).toContainText(/^\d+–\d+ of 1190 are in view$/);
		await expect.poll(first).toBeGreaterThan(5);
		await page.keyboard.press("Alt+ArrowLeft");
		await page.keyboard.press("Alt+ArrowLeft");
		await expect.poll(first).toBe(2);
		// Larger round the base that the keyboard is on, and not round the middle.
		await page.keyboard.press("ArrowRight");
		for (let i = 0; i < 3; i++) await page.keyboard.press("+");
		await expect
			.poll(async () => (await inView(page)).slice(0, 15).join(""))
			.toBe(all.slice(0, 15));
		// Who was led away with the pointer and comes back with the keyboard sees where they are.
		const strip = await boxOf(pane(page).locator("[data-slot=tracks-strip]"));
		await page.mouse.click(strip.x + strip.width / 2, strip.y + 8);
		await expect(tracks(page)).toBeFocused();
		await expect.poll(first).toBeGreaterThan(400);
		await page.keyboard.press("Tab");
		await page.keyboard.press("Shift+Tab");
		await expect(tracks(page)).toBeFocused();
		await expect
			.poll(async () => (await inView(page)).slice(0, 15).join(""))
			.toBe(all.slice(0, 15));
	});

	test("Escape takes back what is dragged, and nothing else; a place is kept while the tracks are closed", async ({
		page,
	}) => {
		await opens(page, "large");
		const all = RECORDS.large.sequence;
		await drag(page, await placeOf(page, 20), await placeOf(page, 32));
		const was = "13 nt of lncRNA-7 (20–32)";
		await expect(selection(page)).toHaveText(was);
		const before = (await inView(page)).join("");
		const strip = await boxOf(pane(page).locator("[data-slot=tracks-strip]"));
		await page.mouse.move(strip.x + 10, strip.y + 8);
		await page.mouse.down();
		await page.mouse.move(strip.x + 400, strip.y + 8, { steps: 4 });
		await expect
			.poll(async () => (await inView(page)).join(""))
			.not.toBe(before);
		await page.keyboard.press("Escape");
		await expect.poll(async () => (await inView(page)).join("")).toBe(before);
		await page.mouse.move(strip.x + 500, strip.y + 8);
		await page.mouse.up();
		expect((await inView(page)).join("")).toBe(before);
		await expect(selection(page)).toHaveText(was);
		const line = await boxOf(page.getByRole("separator"));
		const { height } = await boxOf(pane(page));
		await page.mouse.move(line.x + 300, line.y + 4);
		await page.mouse.down();
		await page.mouse.move(line.x + 300, line.y + 90, { steps: 4 });
		expect((await boxOf(pane(page))).height).toBeGreaterThan(height + 60);
		await page.keyboard.press("Escape");
		await expect
			.poll(async () => (await boxOf(pane(page))).height)
			.toBe(height);
		await page.mouse.up();
		await expect(selection(page)).toHaveText(was);

		await page.mouse.click(strip.x + strip.width / 2, strip.y + 8);
		await expect
			.poll(async () => (await inView(page)).join(""))
			.not.toBe(before);
		const there = (await inView(page)).join("");
		const toggle = views(page).getByRole("button", { name: "Tracks" });
		await toggle.click();
		await expect(pane(page)).toHaveCount(0);
		await toggle.click();
		expect((await inView(page)).join("")).toBe(there);
		// What was selected meanwhile is led to all the same.
		await toggle.click();
		await page.locator("[data-slot=structure-drawing]").focus();
		await page.keyboard.press("g");
		await page.keyboard.type("900-910");
		await page.keyboard.press("Enter");
		await toggle.click();
		await expect
			.poll(async () => (await inView(page)).join(""))
			.toContain(all.slice(899, 910));
	});

	test("the strip that shows all of the record stays under the pointer that widens its window to the whole", async ({
		page,
	}) => {
		await opens(page, "large");
		const strip = pane(page).locator("[data-slot=tracks-strip]");
		const box = await boxOf(strip);
		const window = await boxOf(pane(page).locator("[data-slot=tracks-window]"));
		await tracks(page).focus();
		await page.mouse.move(window.x + window.width - 1, box.y + 8);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width + 20, box.y + 8, { steps: 4 });
		await expect(letters(page)).toHaveCount(0);
		await expect(strip).toHaveCount(1);
		await page.mouse.move(box.x + box.width / 20, box.y + 8, { steps: 4 });
		await expect(letters(page)).not.toHaveCount(0);
		await page.mouse.move(box.x + box.width + 20, box.y + 8, { steps: 4 });
		await page.mouse.up();
		await expect(strip).toHaveCount(0);
		await expect(tracks(page)).toBeFocused();
	});

	test("the line between the tracks and the drawing gives room to either, with the keys too", async ({
		page,
	}) => {
		await opens(page);
		const line = page.getByRole("separator", { name: "Height of the tracks" });
		const heightOf = async () => (await boxOf(pane(page))).height;
		const first = await heightOf();
		const { x, y, width } = await boxOf(line);
		await drag(
			page,
			{ x: x + width / 2, y: y + 4 },
			{ x: x + width / 2, y: y + 104 },
		);
		expect(await heightOf()).toBeCloseTo(first + 100, 0);
		await line.dblclick();
		expect(await heightOf()).toBe(first);
		await line.focus();
		await page.keyboard.press("ArrowDown");
		expect(await heightOf()).toBe(first + 16);
		for (let i = 0; i < 60; i++) await page.keyboard.press("ArrowDown");
		expect((await boxOf(page.locator("[data-view='2D']"))).height).toBe(160);
		for (let i = 0; i < 60; i++) await page.keyboard.press("ArrowUp");
		expect(await heightOf()).toBe(96);
		await page.keyboard.press("End");
		expect((await boxOf(page.locator("[data-view='2D']"))).height).toBe(160);
		await expect(line).toHaveAttribute("aria-valuetext", "100 %");
		await page.keyboard.press("Enter");
		expect(await heightOf()).toBe(first);
		await page.keyboard.press("Home");
		await page.keyboard.press("ArrowUp");
		expect(await heightOf()).toBe(96);
		await expect(names(page)).toHaveCount(0);
		// It rests where a track has its place, and not where there would be empty room.
		await page.keyboard.press("ArrowDown");
		await expect(names(page)).toHaveCount(1);
		const one = await heightOf();
		expect(one).toBeGreaterThan(120);
		await page.keyboard.press("ArrowUp");
		expect(await heightOf()).toBe(96);
		const low = await boxOf(line);
		await page.mouse.move(low.x + 300, low.y + 4);
		await page.mouse.down();
		await page.mouse.move(low.x + 300, low.y + 4 + (one - 96) * 0.3);
		expect(await heightOf()).toBe(96);
		await page.mouse.move(low.x + 300, low.y + 4 + (one - 96) * 0.7);
		expect(await heightOf()).toBe(one);
		await page.mouse.move(low.x + 300, low.y - 300);
		expect(await heightOf()).toBe(96);
		await page.mouse.up();
		// It can be taken a little above it and below it, where there is nothing else.
		for (const beside of [-6, 12]) {
			const at = await boxOf(line);
			const high = await heightOf();
			await page.mouse.move(at.x + 300, at.y + beside);
			await page.mouse.down();
			await page.mouse.move(at.x + 300, at.y + beside + 50, { steps: 3 });
			await page.mouse.up();
			expect(await heightOf()).toBeCloseTo(high + 50, 0);
		}
		await page.keyboard.press("Home");
		await expect(line).toHaveAttribute("aria-valuenow", "96");
		// Dragged beyond the last place they have no more than that, also once there would be room.
		const last = await boxOf(line);
		await drag(
			page,
			{ x: last.x + 300, y: last.y + 4 },
			{ x: last.x + 300, y: 790 },
		);
		const most = await heightOf();
		expect((await boxOf(page.locator("[data-view='2D']"))).height).toBe(160);
		await page.setViewportSize({ width: 1000, height: 1000 });
		// The view under them has the room at once, and the line its new end a moment later.
		await expect(line).toHaveAttribute("aria-valuemax", `${most + 200}`);
		expect(await heightOf()).toBe(most);
	});

	test("where there is no height for both, one of them is shown and the buttons lead to the others", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1000, height: 420 });
		await page.goto("/?structure=RNA-001&model");
		const views = page.getByRole("group", { name: "Views" });
		const view = (name: string) => page.locator(`[data-view="${name}"]`);
		const shown = async (name: string) => {
			await expect(view(name)).toHaveCount(1);
			await expect(page.locator("[data-view]")).toHaveCount(1);
			await expect(views.getByRole("button", { name })).toHaveAttribute(
				"aria-pressed",
				"true",
			);
		};
		await shown("2D");
		await views.getByRole("button", { name: "Tracks" }).click();
		await shown("Tracks");
		const { x, y } = await placeOf(page, 30);
		await page.mouse.click(x, y);
		await views.getByRole("button", { name: "3D" }).click();
		await shown("3D");
		await expect(selection(page)).toContainText("30 of RNA-001");
		// With room again all of them are there.
		await page.setViewportSize({ width: 1000, height: 800 });
		await expect(page.locator("[data-view]")).toHaveCount(3);
		// Whoever is in one of them stays there when it gets low.
		await tracks(page).focus();
		await page.setViewportSize({ width: 1000, height: 420 });
		await shown("Tracks");
		await expect(tracks(page)).toBeFocused();
	});

	test("a record of which nothing else is known is its sequence", async ({
		page,
	}) => {
		await opens(page, "RNA-001&tracks=none&files=no2d,no3d");
		await expect(page.locator("[data-view]")).toHaveCount(1);
		await expect(names(page)).toHaveCount(0);
		await expect(tracks(page).getByText("Stem 1")).toHaveCount(0);
		await tracks(page).focus();
		await page.keyboard.press("ArrowDown");
		await expect(said(page)).toContainText("There is no track");
	});

	test("who cannot see it hears what it has, what is selected and where they are", async ({
		page,
	}) => {
		await opens(page);
		await expect(tracks(page)).toHaveAccessibleDescription(
			/^Nothing is selected\. The cursor is on A1 .*\. SHAPE, from 0 to 1\. SHAPE minus prediction, from −1 to 1\. The question mark shows every key$/,
		);
		await tracks(page).focus();
		await page.keyboard.press("ArrowDown");
		await expect(said(page)).toContainText(/^SHAPE [\d.]+$/);
		await page.keyboard.press("-");
		await expect(said(page)).toContainText("It does not get any smaller");
		await page.keyboard.press("+");
		await expect(said(page)).toContainText(/^1–\d\d of 72 are in view$/);
		await page.keyboard.press("0");
		await expect(said(page)).toContainText("All of it is in view");
	});
});
