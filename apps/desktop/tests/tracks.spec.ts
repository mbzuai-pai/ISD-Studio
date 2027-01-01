// The sequence with its tracks, over a record's drawing and its model (docs/design/workspace-interaction.md, section 13).
import { expect, type Locator, type Page, test } from "@playwright/test";
import { RECORDS, tracksOf } from "../src/viewers/structure/dev/records";
import { valueAt } from "../src/viewers/structure/paint";
import { valueText } from "../src/viewers/structure/say";
import {
	allOf,
	atSize,
	begun,
	columnsOf,
	goneTo,
	isPartly,
	leftOf,
	moved,
	peakOf,
	positionAt,
	showing,
	ticksOf,
	zoomed,
} from "../src/viewers/tracks/along";
import {
	naturalHeight,
	openedHeight,
	rowsOf,
} from "../src/viewers/tracks/heights";
import { DEV } from "./components-page";

test.describe("along the line", () => {
	const long = { length: 1190, width: 760 };
	const short = { length: 72, width: 760 };

	test("a short record is shown whole, and a long one begins so that it can be read", () => {
		expect(begun(short)).toEqual(allOf(short));
		expect(allOf(short).cell).toBeCloseTo(760 / 72);
		expect(allOf({ length: 4, width: 760 }).cell).toBe(16);
		expect(begun(long)).toEqual({ cell: 10, before: 0 });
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
			isWhole: false,
		});
		expect(peakOf(track([0.1, -0.8, 0.5, 0.2], -1), four)).toEqual({
			value: -0.8,
			position: 2,
			isWhole: true,
		});
		expect(peakOf(track([-0.1, -0.8], 0), { from: 1, to: 2 })?.value).toBe(
			-0.1,
		);
		expect(peakOf(track([null, Number.NaN, 1], 0), { from: 1, to: 2 })).toBe(
			undefined,
		);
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
		expect(leftOf(showing(view, long, [200, 200]), 201)).toBeCloseTo(
			long.width - 48,
		);
	});
});

test.describe("one below the other", () => {
	test("rows are whole, high enough and inside the pane at every height, and the button under them has its place", () => {
		for (let height = 96; height < 1200; height += 23)
			for (let count = 0; count <= 12; count++)
				for (const withButton of [false, true]) {
					const { room, values, all } = rowsOf(height, count, true, withButton);
					const where = `${count} in ${height}`;
					expect(values, where).toHaveLength(count);
					const seen = values.filter(
						({ top, height }) => top + height <= room.height,
					);
					// What is in the room ends with a row, or there is none.
					const last = seen.at(-1);
					expect(last ? last.top + last.height : 0, where).toBe(room.height);
					const heights = values.map(({ height }) => height);
					expect(Math.min(24, ...heights), where).toBe(24);
					expect(Math.max(240, ...heights), where).toBe(240);
					const isCut = seen.length < count;
					expect(all > room.height, where).toBe(isCut);
					if (room.height > 0)
						expect(room.top + room.height, where).toBeLessThanOrEqual(
							height - (isCut || withButton ? 28 : 0),
						);
					// Another one would have had no room.
					if (isCut && !withButton)
						expect(
							room.top + (seen.length + 1) * 30 - 6,
							where,
						).toBeGreaterThan(height - 28);
				}
	});

	test("as high as they open, each has room for its name in two lines", () => {
		for (const count of [1, 2, 11]) {
			const high = naturalHeight(count, true);
			expect(rowsOf(high, count, true).values[0].height).toBe(32);
			expect(
				rowsOf(openedHeight(count, true), count, true, true).values[0].height,
			).toBeGreaterThanOrEqual(32);
		}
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
							fill: path.getAttribute("fill"),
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
		const bars = await barsOf("SHAPE");
		const lines = bars.filter(({ fill }) => fill === "var(--outline)");
		const ground = Math.max(...lines.map(({ y }) => y));
		const measured = valuesOf(shape);
		// A line under every base that was measured, and none under the others.
		expect(lines.filter(({ y }) => y === ground)).toHaveLength(measured.length);
		expect(measured.length).toBeLessThan(record.sequence.length);
		const heights = bars
			.filter(({ fill }) => fill !== "var(--outline)")
			.sort((a, b) => a.x - b.x);
		expect(heights).toHaveLength(measured.length);
		heights.forEach(({ x, y, height }, i) => {
			expect(height / 32).toBeCloseTo(measured[i], 1);
			expect(y + height).toBeCloseTo(ground + 1, 3);
			// Its upper edge is seen also where its colour is hardly another one than the ground.
			const edge = lines.find((one) => one.x === x && one.y !== ground);
			if (height >= 2) expect(edge?.y).toBeCloseTo(y - 1, 3);
			else expect(edge).toBe(undefined);
		});
		// What is below zero hangs from the line.
		const both = await barsOf("SHAPE minus prediction");
		const zero = both.find(({ fill }) => fill === "var(--outline)")?.y ?? 0;
		const signed = both
			.filter(({ fill }) => fill !== "var(--outline)")
			.sort((a, b) => a.x - b.x);
		valuesOf(difference).forEach((value, i) => {
			const { y, height } = signed[i];
			expect(height / 16).toBeCloseTo(Math.abs(value), 1);
			expect(value < 0 ? y : y + height).toBeCloseTo(zero, 3);
		});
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
		// One outline round each run of them, in two lines.
		await expect(
			tracks(page).locator("[data-slot=tracks-selection] rect"),
		).toHaveCount(6);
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
		const mark = tracks(page).locator("rect[class*='fill-chalk']");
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

	test("more tracks than there is room for: what paints the bases is the first, and the others are a press away", async ({
		page,
	}) => {
		await opens(page, "large&tracks=9");
		const more = pane(page).getByRole("button", { name: /^\d+ more tracks?$/ });
		const fewer = pane(page).getByRole("button", { name: "Fewer tracks" });
		const isSeen = async (at: Locator) => {
			const [one, room] = [
				await boxOf(at),
				await boxOf(pane(page).getByRole("group", { name: "Colour by" })),
			];
			return (
				one.y >= room.y - 9 && one.y + one.height <= room.y + room.height + 9
			);
		};
		const seen = async () => {
			const all = await names(page).all();
			const are = await Promise.all(all.map(isSeen));
			return are.filter(Boolean).length;
		};
		await expect(names(page)).toHaveCount(11);
		await expect(names(page).first()).toHaveText("SHAPE");
		// What the button says and what is seen are all of them, and none is cut in two.
		const few = await seen();
		await expect(more).toHaveText(`${11 - few} more`);
		await names(page)
			.nth(10)
			.evaluate((at: HTMLElement) => at.click());
		await expect(names(page).first()).toHaveText("Feature 6579");
		await expect(names(page).first()).toHaveAttribute("aria-pressed", "true");
		const before = await boxOf(pane(page));
		await more.click();
		const after = await boxOf(pane(page));
		expect(after.height).toBeGreaterThan(before.height + 100);
		// Where they do not all fit even so, the next press leads on, and says so until the last one is there.
		while (await more.isVisible()) {
			const count = Number(/\d+/.exec((await more.textContent()) ?? "")?.[0]);
			expect(count).toBeLessThan(11 - few);
			await more.click();
		}
		expect(await isSeen(names(page).last())).toBe(true);
		await fewer.click();
		expect((await boxOf(pane(page))).height).toBe(before.height);
		expect(await isSeen(names(page).first())).toBe(true);
		await expect(more).toHaveText(`${11 - few} more`);
		// The wheel goes down through them, and so do the keys.
		const { x, y } = await boxOf(tracks(page));
		await page.mouse.move(x + 300, y + 120);
		await page.mouse.wheel(0, 900);
		await expect.poll(() => isSeen(names(page).last())).toBe(true);
		const back = pane(page).getByRole("button", { name: "Back to the top" });
		await back.click();
		await expect.poll(() => isSeen(names(page).first())).toBe(true);
		await tracks(page).focus();
		for (let i = 0; i < 11; i++) await page.keyboard.press("ArrowDown");
		await expect(readout(page)).toContainText("Feature 5848");
		expect(await isSeen(names(page).last())).toBe(true);
	});

	test("where the tracks cannot have more room the button leads through them", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1000, height: 420 });
		await page.goto("/?structure=large&tracks=9");
		await views(page).getByRole("button", { name: "Tracks" }).click();
		const more = pane(page).getByRole("button", { name: /^\d+ more tracks?$/ });
		const before = Number(/\d+/.exec((await more.textContent()) ?? "")?.[0]);
		await more.click();
		await expect(pane(page).getByText(/^\d+ more$|^Back/)).not.toHaveText(
			`${before} more`,
		);
		while (await more.isVisible()) await more.click();
		await pane(page).getByRole("button", { name: "Back to the top" }).click();
		await expect(more).toHaveText(`${before} more`);
	});

	test("beside a row stand the ends of its scale, and the value of the base that the person is on, in every view", async ({
		page,
	}) => {
		await opens(page);
		await expect(numbers(page)).toHaveText(["10", "1−1"]);
		const { x, y } = await placeOf(page, 23);
		await page.mouse.move(x, y);
		await expect(numbers(page)).toHaveText(["0.891", "0.647"]);
		await page.locator('circle[data-position="12"]').hover();
		await expect(numbers(page)).toHaveText(["–", "–"]);
		await page.mouse.move(2, 2);
		await expect(numbers(page)).toHaveText(["10", "1−1"]);
		await tracks(page).focus();
		await page.keyboard.press("ArrowRight");
		await expect(numbers(page).first()).toHaveText(
			valueText(valueAt(tracksOf(RECORDS["RNA-001"])[0], 2) ?? Number.NaN),
		);
	});

	test("where several bases share a column, the value that is told is the one that is drawn there", async ({
		page,
	}) => {
		await opens(page, "large");
		await pane(page).getByRole("button", { name: "Fit" }).click();
		const [shape] = tracksOf(RECORDS.large);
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
		for (const column of [columns[40], columns[111], columns[322]]) {
			const peak = peakOf(shape, column);
			await page.mouse.move(plot.left + column.x + 0.5, box.y + box.height / 2);
			await expect(readout(page)).toContainText(`${peak?.position} `);
			await expect(numbers(page).first()).toHaveText(
				valueText(peak?.value ?? Number.NaN),
			);
		}
		await expect(page.locator("[data-slot=tracks-pointed]")).toHaveCount(1);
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
		const { x, y } = await boxOf(names(page).first());
		await drag(page, { x: x + 4, y: y + 4 }, { x: x + 60, y: y + 60 });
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
			.poll(async () => (await inView(page)).slice(0, 2).join(""))
			.toBe(all.slice(0, 2));
		// Who was led away with the pointer and comes back with the keyboard sees where they are.
		const strip = await boxOf(pane(page).locator("[data-slot=tracks-strip]"));
		await page.mouse.click(strip.x + strip.width / 2, strip.y + 8);
		await expect(tracks(page)).toBeFocused();
		await expect.poll(first).toBeGreaterThan(400);
		await page.keyboard.press("Tab");
		await page.keyboard.press("Shift+Tab");
		await expect(tracks(page)).toBeFocused();
		await expect
			.poll(async () => (await inView(page)).slice(0, 2).join(""))
			.toBe(all.slice(0, 2));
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
