// The sequence with its tracks, over a record's drawing and its model (docs/design/workspace-interaction.md, section 13).
import { expect, type Locator, type Page, test } from "@playwright/test";
import { RECORDS, tracksOf } from "../src/viewers/structure/dev/records";
import { valueAt } from "../src/viewers/structure/paint";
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
					columns.slice(1).forEach((column, i) => {
						expect(column.from).toBe(columns[i].to + 1);
						expect(column.x).toBe(columns[i].next);
						expect(columns[i].x + columns[i].width).toBeLessThanOrEqual(
							column.x,
						);
					});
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
		});
		expect(peakOf(track([0.1, -0.8, 0.5, 0.2], -1), four)).toEqual({
			value: -0.8,
			position: 2,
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
	const names = (page: Page) => pane(page).locator("p[title]");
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
		const [shape] = tracksOf(record);
		const bars = await row(page, "SHAPE")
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
						width: Number(one[3]),
						height: Number(one[4]),
					})),
				),
			);
		const lines = bars.filter(({ fill }) => fill === "var(--outline)");
		const heights = bars.filter(({ fill }) => fill !== "var(--outline)");
		const measured = record.sequence
			.split("")
			.map((_, i) => valueAt(shape, i + 1))
			.filter((value) => value !== undefined);
		// A line under every base that was measured, and none under the others.
		expect(lines).toHaveLength(measured.length);
		expect(measured.length).toBeLessThan(record.sequence.length);
		const sorted = [...heights].sort((a, b) => a.x - b.x);
		expect(sorted).toHaveLength(measured.length);
		sorted.forEach(({ height }, i) => {
			expect(height / 32).toBeCloseTo(measured[i], 1);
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
		await page.keyboard.down("Shift");
		const other = await boxOf(tracks(page).getByText("Stem 2").first());
		await page.mouse.click(other.x + 3, other.y + other.height / 2);
		await page.keyboard.up("Shift");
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
		await expect(readout(page)).toHaveText(/^C45 · unpaired · .* · SHAPE /);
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
		await expect(readout(page)).toHaveText("This is the last track");
		for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowUp");
		await expect(readout(page)).toHaveText("This is the first row");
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
		const more = pane(page).getByRole("button", { name: /^\d+ more tracks$/ });
		await expect(more).toBeVisible();
		const count = Number(/\d+/.exec((await more.textContent()) ?? "")?.[0]);
		await expect(names(page).first()).toHaveText("SHAPE");
		await page.getByRole("button", { name: /^Colour by/ }).click();
		await page.getByRole("menuitemradio", { name: "Feature 5848" }).click();
		await expect(names(page).first()).toHaveText("Feature 5848");
		const before = await boxOf(pane(page));
		await more.click();
		const after = await boxOf(pane(page));
		expect(after.height).toBeGreaterThan(before.height + 20 * count);
		await pane(page).getByRole("button", { name: "Fewer tracks" }).click();
		expect((await boxOf(pane(page))).height).toBe(before.height);
		// The wheel goes down through them, and so do the keys.
		const last = names(page).last();
		const isSeen = async () => {
			const [one, of] = [await boxOf(last), await boxOf(more)];
			return one.y + one.height <= of.y + 2;
		};
		expect(await isSeen()).toBe(false);
		const { x, y } = await boxOf(tracks(page));
		await page.mouse.move(x + 300, y + 120);
		await page.mouse.wheel(0, 900);
		await expect
			.poll(async () => (await boxOf(last)).y)
			.toBeLessThan(before.y + before.height);
		await page.mouse.wheel(0, -900);
		await tracks(page).focus();
		for (let i = 0; i < 11; i++) await page.keyboard.press("ArrowDown");
		await expect(readout(page)).toContainText("Feature 6579");
		expect((await boxOf(last)).y + 20).toBeLessThan(before.y + before.height);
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
		await expect(readout(page)).toHaveText("There is no track");
	});

	test("who cannot see it hears what it has, what is selected and where they are", async ({
		page,
	}) => {
		await opens(page);
		await expect(tracks(page)).toHaveAccessibleDescription(
			/^SHAPE, from 0 to 1\. SHAPE minus prediction, from −1 to 1\. Nothing is selected\. The cursor is on A1 .*The question mark shows every key$/,
		);
		await tracks(page).focus();
		const said = page.locator("[aria-live=polite].sr-only").last();
		await page.keyboard.press("ArrowDown");
		await expect(said).toContainText(/^SHAPE [\d.]+$/);
		await page.keyboard.press("-");
		await expect(said).toContainText("It does not get any smaller");
		await page.keyboard.press("+");
		await expect(said).toContainText(/^\d+ of 72 bases are in view$/);
		await page.keyboard.press("0");
		await expect(said).toContainText("All of it is in view");
	});
});
