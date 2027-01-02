// An array with one axis as a line: what it shows, that it loses nothing, and that it has the keys and the pointer of the numbers.
import { expect, type Page, test } from "@playwright/test";
import {
	endText,
	inOneRow,
	layOf,
	movedTo,
	reachOf,
	runOf,
	ticksOf,
} from "../src/viewers/array/array";
import { standIn } from "../src/viewers/array/dev/made";
import { downOf } from "../src/viewers/array/Line";
import { DEV } from "./components-page";

test.describe("what a line stands on", () => {
	test("has round numbers, written as short as they can be told apart", () => {
		const texts = (from: number, to: number, most = 6) =>
			ticksOf(from, to, most).map(({ text }) => text);
		expect(texts(0, 2.1)).toEqual(["0", "0.5", "1.0", "1.5", "2.0"]);
		expect(texts(24, 423)).toEqual(["100", "200", "300", "400"]);
		expect(texts(0, 199_990, 5)).toEqual(["0", "50,000", "100,000", "150,000"]);
		expect(texts(0, 2.98e-4)).toEqual([
			"0",
			"5e-5",
			"1e-4",
			"1.5e-4",
			"2e-4",
			"2.5e-4",
		]);
		expect(texts(-1.3, 1.3, 6)).toEqual(["-1.0", "-0.5", "0", "0.5", "1.0"]);
		expect(texts(3e6, 3.4e6, 5)).toEqual([
			"3e+6",
			"3.1e+6",
			"3.2e+6",
			"3.3e+6",
			"3.4e+6",
		]);
		expect(texts(0.9, 1.1, 1)).toEqual(["1.0"]);
		for (const [from, to] of [
			[0.0001, 0.00011],
			[-5e9, 7e11],
			[99.95, 100.05],
		]) {
			const all = ticksOf(from, to, 6);
			expect(all.length).toBeGreaterThan(1);
			expect(all.length).toBeLessThan(8);
			expect(new Set(all.map(({ text }) => text)).size).toBe(all.length);
			for (const { value, text } of all)
				expect(Number(text.replaceAll(",", ""))).toBeCloseTo(
					value,
					3 - Math.floor(Math.log10(to - from)),
				);
		}
	});

	test("goes over all of its height, from the least to the greatest, and a little further to a round number", () => {
		expect(reachOf(0.0377, 4.0021)).toEqual({ from: 0, to: 4.2 });
		expect(reachOf(0.3541, 0.3698)).toEqual({ from: 0.354, to: 0.37 });
		expect(reachOf(-1.32, 1.31).from).toBeCloseTo(-1.4, 9);
		expect(reachOf(0.8, 10_000)).toEqual({ from: 0, to: 10_000 });
		// What has no height stands in the middle.
		expect(reachOf(0, 0)).toEqual({ from: -1, to: 1 });
		expect(reachOf(-8, -8)).toEqual({ from: -12, to: -4 });
		for (const [least, greatest] of [
			[1e-300, 3e-300],
			[-1.7e308, 1.7e308],
			[9_007_199_254_740_992, 9_007_199_254_740_994],
			[0.1, 0.1 + 2 ** -50],
			[-5e9, 7e11],
			[99.95, 100.05],
			[5e-324, 1e-323],
		]) {
			const { from, to } = reachOf(least, greatest);
			expect(from).toBeLessThanOrEqual(least);
			expect(to).toBeGreaterThanOrEqual(greatest);
			expect(to).toBeGreaterThan(from);
			for (const value of [least, greatest]) {
				const down = downOf(value, { from, to }, 400);
				expect(down).toBeGreaterThanOrEqual(7.99);
				expect(down).toBeLessThanOrEqual(392.01);
			}
			// Most of the height is theirs.
			expect(
				downOf(least, { from, to }, 400) - downOf(greatest, { from, to }, 400),
			).toBeGreaterThan(300);
		}
	});

	test("what is no number is called as the file calls it", () => {
		expect(["nan", "inf", "-inf", "1234567", "0.25"].map(endText)).toEqual([
			"nan",
			"inf",
			"-inf",
			"1,234,567",
			"0.25",
		]);
	});

	test("what is taken is the same values there", () => {
		const lay = layOf({
			name: "",
			dtype: "float32",
			shape: [57],
			size: 57,
			bytes: 228,
		});
		const line = inOneRow(lay);
		const taken = { from: { row: 2, column: 7 }, to: { row: 1, column: 3 } };
		const there = movedTo(taken, lay, line);
		expect(there).toEqual({
			from: { row: 0, column: 27 },
			to: { row: 0, column: 13 },
		});
		expect(movedTo(there, line, lay)).toEqual(taken);
		const rows = { ...taken, of: "rows" as const };
		expect(runOf(movedTo(rows, lay, line), line)).toEqual([10, 29]);
		const all = {
			from: { row: 0, column: 0 },
			to: { row: 5, column: 9 },
			of: "rows" as const,
		};
		expect(runOf(movedTo(all, lay, line), line)).toEqual([0, 56]);
	});
});

const grid = (page: Page) => page.getByRole("grid");
const numbers = (page: Page) =>
	page.getByRole("button", { name: "Numbers", exact: true }).click();
const line = (page: Page) => page.locator("[data-slot=array-line]");
const pointed = (page: Page) => page.locator("[data-slot=array-pointed]");
/** Where the keys are, as it is said. */
const here = (page: Page) =>
	page.getByRole("gridcell", { selected: true }).first();
const opens = async (page: Page, query: string, array?: string) => {
	await page.goto(`/?array=${query}`);
	if (array) await page.getByRole("option", { name: array }).click();
	await page.getByRole("button", { name: "Line" }).click();
	await expect(line(page)).toBeVisible();
	await expect.poll(() => inkAt(page, 0.5)).toBeGreaterThan(0);
};
/** How many pixels of this column of the line are drawn on, of its whole height or of a part; the places are shares of it. */
const inkAt = (page: Page, x: number, from = 0, to = 1) =>
	line(page).evaluate(
		(at: HTMLCanvasElement, [x, from, to]) => {
			const pen = at.getContext("2d");
			const top = Math.round(from * at.height);
			const high = Math.max(Math.round(to * at.height) - top, 1);
			const { data } = pen?.getImageData(
				Math.min(Math.floor(x * at.width), at.width - 1),
				top,
				1,
				high,
			) ?? { data: [] };
			let ink = 0;
			for (let i = 3; i < data.length; i += 4) if (data[i] > 60) ink++;
			return ink;
		},
		[x, from, to],
	);
const boxOfLine = async (page: Page) => {
	const box = await line(page).boundingBox();
	if (!box) throw new Error("There is no line.");
	return box;
};
const goTo = async (page: Page, words: string) => {
	await page.getByRole("textbox", { name: "Go to a place" }).fill(words);
	await page.keyboard.press("Enter");
};
/** The pointer over the value with this number, of so many. */
const pointsTo = async (page: Page, nth: number, of: number) => {
	const box = await line(page).boundingBox();
	if (!box) throw new Error("There is no line.");
	await page.mouse.move(
		box.x + ((nth + 0.5) / of) * box.width,
		box.y + box.height / 2,
	);
};
const goes = async (page: Page, to: string) => {
	await page.getByRole("textbox", { name: "Go to a place" }).fill(to);
	await page.keyboard.press("Enter");
};
const clipboard = (page: Page) =>
	page.evaluate(() => navigator.clipboard.readText());

test.describe("a line", () => {
	test.use({
		baseURL: DEV,
		viewport: { width: 1000, height: 520 },
		permissions: ["clipboard-read", "clipboard-write"],
	});

	test("loses no peak, however many values stand in one pixel, and each can be read and taken", async ({
		page,
	}) => {
		await opens(page, "training", "grad_norm");
		// Three of 20,000 are 10,000 and all others about 1.
		await expect(page.getByText("10,000", { exact: true })).toHaveCount(3);
		const near = async (nth: number, from: number, to: number) =>
			Math.max(
				await inkAt(page, (nth + 0.5) / 20_000, from, to),
				await inkAt(page, (nth + 14) / 20_000, from, to),
				await inkAt(page, (nth - 14) / 20_000, from, to),
			);
		for (const nth of [4200, 11_201, 18_202])
			await expect.poll(() => near(nth, 0.05, 0.9)).toBeGreaterThan(200);
		for (const nth of [2000, 9000, 15_000])
			expect(await near(nth, 0, 0.9)).toBe(0);
		// Beside the peak, and not only on it: on the way up to it nothing else is meant.
		const box = await boxOfLine(page);
		const at = (nth: number) => box.x + (nth / 20_000) * box.width;
		await page.mouse.move(at(4200) + 3, box.y + 40);
		await expect(pointed(page)).toHaveText("4,20010,000");
		// Where the others are it is these that are told, and right under the peak still that one.
		const told = /^4,\d{3}–4,\d{3}mean 1\.0[\d.]+ to 1\.\d+$/;
		await page.mouse.move(at(4200) + 3, box.y + box.height - 6);
		await expect(pointed(page)).toHaveText(told);
		await page.mouse.move(at(4200), box.y + box.height - 20);
		await expect(pointed(page)).toHaveText("4,20010,000");
		await page.mouse.move(at(4200) + 12, box.y + 40);
		await expect(pointed(page)).toHaveText(told);
		await page.mouse.click(at(11_201) - 2, box.y + 30);
		await expect(here(page)).toHaveAttribute(
			"aria-label",
			"10000.0000, at 11201",
		);
		await expect(page.locator("[data-slot=array-spot]").first()).toBeVisible();
		// Larger it is round that one, until the three of them are no part of it, and its height is that of what is in sight.
		for (let i = 0; i < 12; i++) await page.keyboard.press("+");
		await expect(
			page.getByRole("columnheader", { name: "11,201", exact: true }),
		).toHaveCount(1);
		await goTo(page, "5000:5400");
		await expect(page.getByText("1.2", { exact: true })).toBeVisible();
		await expect(page.getByText("10,000", { exact: true })).toHaveCount(1);
	});

	test("what only rises is a straight line, also where nobody knows its end", async ({
		page,
	}) => {
		await opens(page, "offsets");
		await expect.poll(() => inkAt(page, 0.99)).toBeGreaterThan(0);
		await expect(page.getByText("1e+9", { exact: true })).toBeVisible();
		for (const x of [0.1, 0.3, 0.5, 0.7, 0.9]) {
			const at = 0.97 - 0.915 * x;
			expect(await inkAt(page, x)).toBeGreaterThan(0);
			expect(await inkAt(page, x, at - 0.03, at + 0.03)).toBe(
				await inkAt(page, x),
			);
		}
	});

	test("what is taken fills the pane with one press, and all comes back with another", async ({
		page,
	}) => {
		await opens(page, "training", "loss");
		const closer = page.getByRole("button", { name: "Zoom to the selection" });
		const back = page.getByRole("button", { name: "Zoom out" });
		const over = (name: string) =>
			page.getByRole("columnheader", { name, exact: true });
		await expect(closer).toHaveCount(0);
		await expect(back).toHaveCount(0);
		const box = await boxOfLine(page);
		await page.mouse.move(box.x + 0.25 * box.width, box.y + 60);
		await page.mouse.down();
		await page.mouse.move(box.x + 0.35 * box.width, box.y + 90, { steps: 4 });
		await page.mouse.up();
		await closer.click();
		await expect(over("10,000")).toHaveCount(0);
		await expect(closer).toHaveCount(0);
		const run = await page.locator("[data-slot=array-run]").boundingBox();
		expect(run?.width).toBeGreaterThan(0.85 * box.width);
		expect(run?.width).toBeLessThan(0.95 * box.width);
		// The next array with as many values is seen in the same part of them.
		await page.getByRole("option", { name: "learning_rate" }).click();
		await expect(over("6,000")).toHaveCount(1);
		await expect(over("10,000")).toHaveCount(0);
		// And what was taken of the one is taken of the other, all of it.
		await expect(
			page.getByRole("button", { name: /^Copy [12],\d{3} values$/ }),
		).toBeVisible();
		await back.click();
		await expect(over("10,000")).toHaveCount(1);
		await expect(over("18,000")).toHaveCount(1);
		await expect(back).toHaveCount(0);
		// One with fewer has its own.
		await page.getByRole("option", { name: "loss" }).click();
		await goTo(page, "0:500");
		await expect(over("400")).toHaveCount(1);
		await expect(over("2,000")).toHaveCount(0);
		await page.getByRole("option", { name: "validation_f1" }).click();
		await expect(over("38")).toHaveCount(1);
		await expect(over("0")).toHaveCount(1);
		// And whoever comes back from there is where they were.
		await page.getByRole("option", { name: "loss" }).click();
		await expect(over("400")).toHaveCount(1);
		await expect(over("2,000")).toHaveCount(0);
	});

	test("a drag that begins at its scale begins at the first value, and the plain wheel moves it", async ({
		page,
	}) => {
		const errors: string[] = [];
		page.on("console", (one) => {
			if (one.type() === "error") errors.push(one.text());
		});
		await opens(page, "training", "loss");
		const box = await boxOfLine(page);
		await page.mouse.move(box.x - 12, box.y + 60);
		await page.mouse.down();
		await page.mouse.move(box.x + 0.1 * box.width, box.y + 90, { steps: 4 });
		await page.mouse.up();
		await expect(
			page.getByRole("button", { name: /^Copy (?:1,9|2,0)\d\d values$/ }),
		).toBeVisible();
		await page.getByRole("button", { name: "Zoom to the selection" }).click();
		await expect(
			page.getByRole("columnheader", { name: "0", exact: true }),
		).toHaveCount(1);
		await line(page).hover();
		await page.mouse.wheel(0, 300);
		await expect(
			page.getByRole("columnheader", { name: "0", exact: true }),
		).toHaveCount(0);
		// Nothing is drawn over and over while more of it comes under a pointer that stays.
		await page.getByRole("option", { name: "signal" }).click();
		await line(page).hover();
		for (let n = 0; n < 6; n++) await page.mouse.wheel(0, 900);
		await expect(page.locator("[data-slot=array-gap]")).toHaveCount(0);
		expect(errors).toEqual([]);
	});

	test("a drag beyond its edge takes the very last value, and both ends are told", async ({
		page,
	}) => {
		await opens(page, "training", "loss");
		const box = await boxOfLine(page);
		await page.mouse.move(box.x + 0.9 * box.width, box.y + 60);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width + 30, box.y + 90, { steps: 4 });
		await page.mouse.up();
		await expect(here(page)).toHaveAttribute("aria-label", /, at 19999$/);
		const heads = page.getByRole("columnheader");
		await expect(heads.filter({ hasText: "19,999" })).toHaveCount(1);
		await expect(heads.filter({ hasText: /^1[78],\d\d[^0]$/ })).toHaveCount(1);
	});

	test("what is on its way has a place, and no number over it is cut", async ({
		page,
	}) => {
		await page.goto("/?array=training");
		await page.getByRole("option", { name: "step" }).click();
		await expect(page.getByRole("button", { name: "Line" })).toBeVisible();
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		await page.getByRole("button", { name: "Line" }).click();
		const gap = page.locator("[data-slot=array-gap]");
		await expect(gap.first()).toBeVisible();
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		await expect(gap).toHaveCount(0);
		await page.getByRole("option", { name: "signal" }).click();
		await goTo(page, "1000000-1050000");
		// The ends of what is taken are told also where they have no room at their place.
		await page.keyboard.press("Escape");
		await line(page).hover();
		const cut = () =>
			page.evaluate(() =>
				[...document.querySelectorAll("[role=columnheader]")]
					.filter((one) => {
						const range = document.createRange();
						range.selectNodeContents(one);
						const box = one.parentElement?.getBoundingClientRect();
						const own = range.getBoundingClientRect();
						return (
							own.left < (box?.left ?? 0) - 1 ||
							own.right > (box?.right ?? 0) + 1
						);
					})
					.map((one) => one.textContent),
			);
		expect(await cut()).toEqual([]);
		// Wherever it stands: some number is at its left edge before long, and each stands over its value.
		const off = () =>
			page.evaluate(() => {
				const all = [...document.querySelectorAll("[role=columnheader]")].map(
					(one) => {
						const range = document.createRange();
						range.selectNodeContents(one);
						const { left, width } = range.getBoundingClientRect();
						return {
							n: Number(one.textContent?.replaceAll(",", "")),
							x: left + width / 2,
						};
					},
				);
				const [a, b] = all.slice(-2);
				const unit = (b.x - a.x) / (b.n - a.n);
				return all.filter(
					({ n, x }) => Math.abs(a.x + (n - a.n) * unit - x) > 2,
				).length;
			});
		for (let n = 0; n < 12; n++) {
			await page.mouse.wheel(17, 0);
			expect(await cut()).toEqual([]);
			expect(await off()).toBe(0);
		}
	});

	test("made very large it goes on to the next value beyond its edge, and what is no number is read at its foot", async ({
		page,
	}) => {
		await opens(page, "profile");
		await goTo(page, "1000-1030");
		await expect(
			page.getByRole("columnheader", { name: "1,030", exact: true }),
		).toHaveCount(1);
		// Each value has more than ten pixels here, and the line comes in from the left and leaves at the right, wherever it stands.
		await line(page).hover();
		for (let n = 0; n < 8; n++) {
			await expect.poll(() => inkAt(page, 0)).toBeGreaterThan(0);
			expect(await inkAt(page, 0.999)).toBeGreaterThan(0);
			await page.mouse.wheel(4, 0);
		}
		// Of all 1,534 more than one stands in a pixel: at the foot is the one that is no number.
		await page.keyboard.press("0");
		await expect(
			page.getByRole("columnheader", { name: "1,500", exact: true }),
		).toHaveCount(1);
		const box = await boxOfLine(page);
		const at = (nth: number) => box.x + ((nth + 0.5) / 1534) * box.width;
		await page.mouse.move(at(707), box.y + box.height - 2);
		await expect(pointed(page)).toHaveText("707nan");
		await page.mouse.move(at(707), box.y + 20);
		await expect(pointed(page)).not.toHaveText(/nan/);
	});

	test("a place that is told keeps its room: no other number stands on it", async ({
		page,
	}) => {
		await opens(page, "training", "loss");
		await line(page).hover();
		for (const at of ["4990", "5300", ..."+".repeat(12)]) {
			// The last one stands at the edge, and its number beside its place.
			if (at !== "+") await goes(page, at);
			else {
				await goes(page, "19999");
				await page.keyboard.press("+");
			}
			await expect(here(page)).toHaveAttribute("aria-label", /at \d+$/);
			const over = await page.evaluate(() => {
				const all = [...document.querySelectorAll("[role=columnheader]")]
					.map((one) => {
						const range = document.createRange();
						range.selectNodeContents(one);
						const { left, right } = range.getBoundingClientRect();
						return { left, right };
					})
					.sort((a, b) => a.left - b.left);
				return all.filter((one, i) => i > 0 && one.left < all[i - 1].right + 4)
					.length;
			});
			expect(over).toBe(0);
		}
	});

	test("where there is nothing but what is no number, that is told however high the pointer is, and its part that is on its way is soon seen as that", async ({
		page,
	}) => {
		await opens(page, "lines", "alone");
		const box = await boxOfLine(page);
		await page.mouse.move(box.x + (120.5 / 300) * box.width, box.y + 40);
		await expect(pointed(page)).toHaveText("120nan");
		await page.goto("/?array=training&file=slow");
		await page.getByRole("option", { name: "loss" }).click();
		// At first it does not grow piece by piece.
		await expect(page.locator("[data-slot=array-gap]").first()).toBeVisible({
			timeout: 20_000,
		});
		await expect(line(page)).toBeVisible();
	});

	test("a band of noise has no stripes, which would pass for something in the values", async ({
		page,
	}) => {
		await opens(page, "training", "signal");
		await expect.poll(() => inkAt(page, 0.99)).toBeGreaterThan(0);
		const pale = await line(page).evaluate((at: HTMLCanvasElement) => {
			const { width, height } = at;
			const { data } = at
				.getContext("2d")
				?.getImageData(0, 0, width, height) ?? {
				data: [],
			};
			let pale = 0;
			for (let x = 0; x < width; x++) {
				const inked: number[] = [];
				for (let y = 0; y < height; y++) {
					const alpha = data[(y * width + x) * 4 + 3];
					if (alpha > 0) inked.push(alpha);
				}
				// But for its two ends each pixel of a column is wholly the line's.
				inked.sort((a, b) => a - b);
				if (inked[Math.floor(inked.length / 2)] < 250) pale++;
			}
			return pale;
		});
		expect(pale).toBeLessThan(5);
	});

	test("ends where there is no number, and has a sign there", async ({
		page,
	}) => {
		await opens(page, "training", "validation_f1");
		await expect.poll(() => inkAt(page, 22.9 / 40)).toBe(0);
		expect(await inkAt(page, 23.5 / 40, 0, 0.95)).toBe(0);
		expect(await inkAt(page, 23.5 / 40, 0.97, 1)).toBeGreaterThan(0);
		expect(await inkAt(page, 20 / 40)).toBeGreaterThan(0);
	});

	test("a few that are no numbers have their sign among two million others, at any size", async ({
		page,
	}) => {
		await opens(page, "needles", "trace");
		await expect
			.poll(() => inkAt(page, 1_500_004 / 2_000_000, 0.98, 1))
			.toBeGreaterThan(0);
		expect(await inkAt(page, 0.7, 0.98, 1)).toBe(0);
		await goTo(page, "1450000-1549999");
		// A tenth of it lies beside what was asked for.
		const at = 0.5 + (1_500_004 - 1_500_000) / 110_000;
		await expect.poll(() => inkAt(page, at, 0.98, 1)).toBeGreaterThan(0);
		await expect.poll(() => inkAt(page, 0.3, 0.98, 1)).toBe(0);
	});

	test("the number of what is taken stands on no other, however wide the pane is", async ({
		page,
	}) => {
		await opens(page, "training", "loss");
		await goTo(page, "19999");
		const last = page.getByRole("columnheader").filter({ hasText: "19,999" });
		for (let wide = 760; wide < 1000; wide += 10) {
			await page.setViewportSize({ width: wide, height: 600 });
			await expect(last).toHaveCount(1);
			const gaps = () =>
				page.getByRole("columnheader").evaluateAll((all) => {
					const range = document.createRange();
					const sides = all
						.map((one) => {
							range.selectNodeContents(one);
							return range.getBoundingClientRect();
						})
						.sort((a, b) => a.left - b.left);
					return Math.min(
						...sides.slice(1).map((one, i) => one.left - sides[i].right),
					);
				});
			await expect.poll(gaps).toBeGreaterThan(3);
		}
	});

	test("one value alone among others that are none has its dot", async ({
		page,
	}) => {
		await opens(page, "lines", "alone");
		await expect
			.poll(() => inkAt(page, 150.5 / 300, 0, 0.95))
			.toBeGreaterThan(0);
		expect(await inkAt(page, 140.5 / 300, 0, 0.95)).toBe(0);
		expect(await inkAt(page, 160.5 / 300, 0, 0.95)).toBe(0);
	});

	test("says which value the pointer is on, and the name of its row", async ({
		page,
	}) => {
		await opens(page, "embeddings", "length");
		await pointsTo(page, 734, 1402);
		await expect(pointed(page)).toHaveText(/^RNA-73\d73\d\d\d+$/);
		await opens(page, "training", "step");
		await pointsTo(page, 9000, 20_000);
		await expect(pointed(page)).toHaveText(
			/^(8,9|9,0)\d\d–9,0\d\dmean [89]\d+,\d\d0 to 90,\d\d0$/,
		);
	});

	test("a part of it is copied as it is in the file", async ({ page }) => {
		await opens(page, "profile");
		const box = await line(page).boundingBox();
		if (!box) throw new Error("There is no line.");
		const at = (nth: number) => box.x + ((nth + 0.5) / 1534) * box.width;
		await page.mouse.move(at(700), box.y + 90);
		await page.mouse.down();
		await page.mouse.move(at(760), box.y + 120, { steps: 3 });
		await page.mouse.up();
		await expect(page.locator("[data-slot=array-run]")).toBeVisible();
		const button = page.getByRole("button", { name: /^Copy \d+ values$/ });
		await expect(button).toBeVisible();
		const many = Number(
			/\d+/.exec((await button.getAttribute("aria-label")) ?? "")?.[0] ??
				/\d+/.exec((await button.textContent()) ?? "")?.[0],
		);
		expect(Math.abs(many - 61)).toBeLessThan(3);
		await page.keyboard.press("ControlOrMeta+c");
		await expect
			.poll(async () => (await clipboard(page)).split("\n").length)
			.toBe(many);
		const copied = await clipboard(page);
		// The same block among the numbers is the same copy.
		await numbers(page);
		await expect(line(page)).toHaveCount(0);
		await expect(button).toBeVisible();
		await page.evaluate(() => navigator.clipboard.writeText("-"));
		await grid(page).focus();
		await page.keyboard.press("ControlOrMeta+c");
		await expect.poll(() => clipboard(page)).toBe(copied);
	});

	test("whole rows of the numbers are the same values in the line", async ({
		page,
	}) => {
		await opens(page, "profile");
		await numbers(page);
		await page.getByRole("rowheader", { name: "20", exact: true }).click();
		await page
			.getByRole("rowheader", { name: "50", exact: true })
			.click({ modifiers: ["Shift"] });
		const button = page.getByRole("button", { name: "Copy 40 values" });
		await expect(button).toBeVisible();
		await page.keyboard.press("ControlOrMeta+c");
		await expect
			.poll(async () => (await clipboard(page)).split("\n").length)
			.toBe(40);
		const copied = await clipboard(page);
		await page.getByRole("button", { name: "Line" }).click();
		const [run, all] = [
			await page.locator("[data-slot=array-run]").boundingBox(),
			await line(page).boundingBox(),
		];
		if (!run || !all) throw new Error("Nothing is taken.");
		expect((run.x - all.x) / all.width).toBeCloseTo(20 / 1534, 2);
		expect(run.width / all.width).toBeCloseTo(40 / 1534, 2);
		await expect(button).toBeVisible();
		await page.evaluate(() => navigator.clipboard.writeText("-"));
		await page.keyboard.press("ControlOrMeta+c");
		await expect.poll(() => clipboard(page)).toBe(copied);
		// One more with Shift, and one less among the numbers.
		await page.keyboard.press("Shift+ArrowRight");
		await expect(
			page.getByRole("button", { name: "Copy 41 values" }),
		).toBeVisible();
		await page.getByRole("button", { name: "Line" }).click();
		await expect(here(page)).toBeVisible();
		await grid(page).focus();
		await page.keyboard.press("Shift+ArrowLeft");
		await expect(button).toBeVisible();
	});

	test("goes along with the keys, and stays at a value from the one to the other", async ({
		page,
	}) => {
		await opens(page, "profile");
		await page.getByRole("textbox", { name: "Go to a place" }).fill("537");
		await page.keyboard.press("Enter");
		await expect(here(page)).toHaveAttribute("aria-label", /, at 537$/);
		await page.keyboard.press("ArrowRight");
		await expect(here(page)).toHaveAttribute("aria-label", /, at 538$/);
		await page.keyboard.press("PageDown");
		await expect(here(page)).toHaveAttribute("aria-label", /, at 69\d$/);
		await page.keyboard.press("PageUp");
		await expect(here(page)).toHaveAttribute("aria-label", /, at 538$/);
		// Larger it is round the same value.
		for (let i = 0; i < 12; i++) await page.keyboard.press("+");
		await page.keyboard.press("ArrowRight");
		await expect(here(page)).toHaveAttribute("aria-label", /, at 539$/);
		await expect(
			page.getByRole("columnheader", { name: "539", exact: true }),
		).toHaveCount(1);
		await expect(
			page.getByRole("columnheader", { name: "1,500", exact: true }),
		).toHaveCount(0);
		await page.keyboard.press("0");
		await expect(
			page.getByRole("columnheader", { name: "1,500", exact: true }),
		).toHaveCount(1);
		await numbers(page);
		await expect(here(page)).toHaveAttribute("aria-label", /, at 539$/);
		await expect(here(page)).toBeInViewport();
		await page.keyboard.press("End");
		await grid(page).focus();
		await page.keyboard.press("ControlOrMeta+End");
		await expect(here(page)).toHaveAttribute("aria-label", /, at 1533$/);
		await page.getByRole("button", { name: "Line" }).click();
		await expect(here(page)).toHaveAttribute("aria-label", /, at 1533$/);
	});

	test("is made larger at the pointer, and the numbers go on from there", async ({
		page,
	}) => {
		await opens(page, "profile");
		await pointsTo(page, 1200, 1534);
		const at = async () =>
			Number(
				await pointed(page)
					.locator("span")
					.filter({ hasText: /^[\d,]+$/ })
					.textContent()
					.then((text) => text?.replace(",", "")),
			);
		expect(Math.abs((await at()) - 1200)).toBeLessThan(3);
		await page.keyboard.down("Control");
		for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -100);
		await page.keyboard.up("Control");
		await expect(
			page.getByRole("columnheader", { name: "1,000", exact: true }),
		).toHaveCount(0);
		expect(Math.abs((await at()) - 1200)).toBeLessThan(3);
		const box = await line(page).boundingBox();
		if (!box) throw new Error("There is no line.");
		await page.mouse.click(box.x + box.width / 2, box.y + 40);
		const label = (await here(page).getAttribute("aria-label")) ?? "";
		await page.keyboard.press("Escape");
		await expect(here(page)).toHaveCount(0);
		// Nothing is taken, and the keys are still where they were.
		await numbers(page);
		await expect(line(page)).toHaveCount(0);
		await grid(page).evaluate((at: HTMLElement) => at.focus());
		await page.keyboard.press("ArrowRight");
		await expect(here(page)).toHaveAttribute("aria-label", label);
	});

	test("a matrix beside it is a picture, and words are neither", async ({
		page,
	}) => {
		await opens(page, "embeddings", "length");
		await page.getByRole("option", { name: "attention" }).click();
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await expect(line(page)).toHaveCount(0);
		await page.getByRole("option", { name: "ids" }).click();
		await expect(page.getByRole("gridcell").first()).toHaveText("RNA-001");
		await expect(
			page.getByRole("button", { name: /^(?:Line|Picture)$/ }),
		).toHaveCount(0);
	});

	test("millions are in sight at once by a few answers, and where it is made larger only that part is read", async ({
		page,
	}) => {
		await opens(page, "training", "signal");
		await expect
			.poll(() => inkAt(page, 0.99), { timeout: 20_000 })
			.toBeGreaterThan(0);
		await expect(page.locator("[data-slot=bar-thumb]")).toHaveCount(0);
		const asked = () =>
			page.evaluate(
				() =>
					window.arrayDev?.asked.filter(({ name }) => name === "signal") ?? [],
			);
		expect((await asked()).length).toBeLessThan(12);
		await goTo(page, "1500000-1520000");
		await expect(
			page.getByRole("columnheader", { name: "1,510,000", exact: true }),
		).toHaveCount(1);
		await expect
			.poll(
				async () =>
					(await asked()).filter(({ from, down = 1 }) => down === 1 && from > 0)
						.length,
			)
			.toBeGreaterThan(18);
		for (const { from, down = 1 } of await asked())
			if (down === 1 && from > 0) {
				expect(from).toBeGreaterThan(1_490_000);
				expect(from).toBeLessThan(1_530_000);
			}
	});

	test("one value among two million is seen, told with its place, and taken", async ({
		page,
	}) => {
		await opens(page, "needles", "trace");
		const box = await boxOfLine(page);
		const at = (nth: number) => box.x + ((nth + 0.5) / 2_000_000) * box.width;
		/** Whether there is a sign at the foot, at this pixel or beside it. */
		const signs = async (nth: number) => {
			let ink = 0;
			for (const by of [-1, 0, 1])
				ink += await inkAt(
					page,
					nth / 2_000_000 + by / box.width,
					1 - 4 / box.height,
				);
			return ink;
		};
		expect(await signs(1_500_000)).toBeGreaterThan(0);
		expect(await signs(1_000_000)).toBe(0);
		await page.mouse.move(at(1_234_567) + 2, box.y + 40);
		await expect(pointed(page)).toHaveText("1,234,5675");
		await page.mouse.down();
		await page.mouse.up();
		await expect(here(page)).toHaveAttribute("aria-label", /at 1234567$/);
		await expect(page.getByRole("button", { name: "Copy 5.0" })).toBeVisible();
		// From there the keys go from value to value, and each is told.
		await page.keyboard.press("ArrowRight");
		await expect(here(page)).toHaveAttribute(
			"aria-label",
			/^-?0\.\d+, at 1234568$/,
		);
		await page.mouse.move(at(300_077), box.y + 20);
		await expect(pointed(page)).toHaveText("300,077-4");
		// What is no number has its sign at the foot, and there it is told.
		for (const up of [2, 18]) {
			await page.mouse.move(at(1_500_004), box.y + box.height - up);
			await expect(pointed(page)).toHaveText("1,500,000nan");
		}
		await page.mouse.move(at(1_500_004), box.y + 40);
		await expect(pointed(page)).not.toHaveText(/nan/);
	});

	test("until the place of a value is known none is told, and a press waits for it", async ({
		page,
	}) => {
		await opens(page, "needles", "trace");
		const box = await boxOfLine(page);
		const at = (nth: number) => box.x + ((nth + 0.5) / 2_000_000) * box.width;
		const holds = (holds?: "all") =>
			page.evaluate((holds) => {
				if (window.arrayDev) window.arrayDev.holds = holds;
			}, holds);
		await holds("all");
		const [place, value] = [
			pointed(page).locator("span").first(),
			pointed(page).locator("span").last(),
		];
		await page.mouse.move(at(300_077), box.y + 20);
		await expect(value).toHaveText("-4");
		await expect(place).toBeHidden();
		await page.mouse.down();
		await page.mouse.up();
		await expect(here(page)).toHaveCount(0);
		// Whoever goes to another place meanwhile wants that one.
		await goTo(page, "700000");
		await expect(here(page)).toHaveAttribute("aria-label", /at 700000$/);
		await page.mouse.move(at(300_077) + 0.5, box.y + 20);
		await expect(value).toHaveText("-4");
		await holds();
		await expect(place).toBeVisible();
		await expect(place).toHaveText("300,077");
		await expect(here(page)).toHaveAttribute("aria-label", /at 700000$/);
		// And whoever stays has it as soon as it is known.
		await holds("all");
		await page.mouse.move(at(1_234_567) + 1, box.y + 20);
		await expect(value).toHaveText("5");
		await expect(place).toBeHidden();
		await page.mouse.down();
		await page.mouse.up();
		await expect(here(page)).toHaveCount(0);
		await holds();
		await expect(here(page)).toHaveAttribute("aria-label", /at 1234567$/);
	});

	test("whoever makes it larger a pixel beside a peak comes to that peak", async ({
		page,
	}) => {
		await opens(page, "needles", "trace");
		const box = await boxOfLine(page);
		await page.mouse.move(
			Math.round(box.x + (300_077 / 2_000_000) * box.width) + 2,
			box.y + box.height - 60,
		);
		for (let i = 0; i < 24; i++) {
			await expect(pointed(page)).toHaveText("300,077-4");
			await page.keyboard.down("Control");
			await page.mouse.wheel(0, -100);
			await page.keyboard.up("Control");
		}
	});

	test("whoever makes it larger means the same peak all along, also while the file takes its time", async ({
		page,
	}) => {
		await opens(page, "needles", "trace");
		const box = await boxOfLine(page);
		const holds = (holds?: "all") =>
			page.evaluate((holds) => {
				if (window.arrayDev) window.arrayDev.holds = holds;
			}, holds);
		await holds("all");
		await page.mouse.move(
			Math.round(box.x + (300_077 / 2_000_000) * box.width) + 1,
			box.y + 20,
		);
		const value = pointed(page).locator("span").last();
		for (let i = 0; i < 10; i++) {
			await expect(value).toHaveText("-4");
			await page.keyboard.down("Control");
			await page.mouse.wheel(0, -100);
			await page.keyboard.up("Control");
		}
		await expect(value).toHaveText("-4");
		await holds();
		await expect(pointed(page)).toHaveText("300,077-4");
		await expect(pointed(page).locator("span").first()).toBeVisible();
	});

	test("of few values too the peak beside the pointer comes to it", async ({
		page,
	}) => {
		await opens(page, "ends", "brief");
		const box = await boxOfLine(page);
		const x = Math.round(box.x + (12_345.5 / 40_000) * box.width) + 3;
		await page.mouse.move(x, box.y + box.height / 2);
		for (let i = 0; i < 12; i++) {
			await expect(pointed(page)).toHaveText("12,3459");
			await page.keyboard.down("Control");
			await page.mouse.wheel(0, -100);
			await page.keyboard.up("Control");
		}
		// It has come to the pointer, and a pixel further on it is still there.
		await page.mouse.move(x + 1, box.y + box.height / 2);
		await expect(pointed(page)).toHaveText("12,3459");
	});

	test("a slope is no peak: there the mean of those is told that share the pixel", async ({
		page,
	}) => {
		await opens(page, "ends", "spike");
		const box = await boxOfLine(page);
		// Where it rises the most, and it goes from -1 to 9.
		const nth = 3 * 2 * Math.PI * 90_000;
		for (const up of [10, 8, 6, 4, -4, -6, -8, -10]) {
			await page.mouse.move(
				box.x + (nth / 3_000_321) * box.width,
				box.y + 0.9 * box.height - up,
			);
			await expect(pointed(page)).toHaveText(/^[\d,]+–[\d,]+mean /);
		}
	});

	test("where all that share a pixel are the same one is told with its name, and how many are no number", async ({
		page,
	}) => {
		await opens(page, "reads", "quality");
		await pointsTo(page, 50_000, 200_000);
		await expect(pointed(page)).toHaveText(/^read-(\d{5})\d\d,\d{3}30$/);
		// Which one is none of them nobody can see there: so none is named, and a press takes all of them.
		await pointsTo(page, 150_000, 200_000);
		await expect(pointed(page)).toHaveText(
			/^1\d\d,\d{3}–1\d\d,\d{3}30\d+ nan$/,
		);
		await page.mouse.down();
		await page.mouse.up();
		await expect(
			page.getByRole("button", { name: /^Copy \d+ values$/ }),
		).toBeVisible();
	});

	test("the least and the greatest value lead to where they stand", async ({
		page,
	}) => {
		await opens(page, "needles", "trace");
		await page.getByRole("button", { name: "5", exact: true }).click();
		await expect(here(page)).toHaveAttribute(
			"aria-label",
			"5.0000, at 1234567",
		);
		await page.getByRole("button", { name: "-4", exact: true }).click();
		await expect(here(page)).toHaveAttribute(
			"aria-label",
			"-4.0000, at 300077",
		);
	});

	test("whoever makes it larger sees what was there until all of it has come", async ({
		page,
	}) => {
		await opens(page, "needles", "trace");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		const ask = () => page.evaluate(() => window.arrayDev?.asked.length ?? 0);
		for (const part of ["1000000-1400000", "1230000-1240000"]) {
			const before = await ask();
			await goTo(page, part);
			await expect.poll(ask).toBeGreaterThan(before);
			for (const x of [0.1, 0.5, 0.9])
				await expect.poll(() => inkAt(page, x)).toBeGreaterThan(0);
			await expect(page.locator("[data-slot=array-gap]")).toHaveCount(0);
		}
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		const box = await boxOfLine(page);
		// The one value is at its place: 10,001 of them and a tenth of that beside them are in sight.
		const unit = box.width / (10_001 * 1.1);
		await page.mouse.move(
			box.x + box.width / 2 + (1_234_567 - 1_235_000) * unit,
			box.y + 60,
		);
		await expect(pointed(page)).toHaveText("1,234,5675");
	});

	test("the last value of all is seen, however many share its pixel", async ({
		page,
	}) => {
		await opens(page, "ends", "spike");
		const last = () => inkAt(page, 1, 0, 0.5);
		await expect.poll(last).toBeGreaterThan(0);
		expect(await inkAt(page, 0.9, 0, 0.5)).toBe(0);
		await goTo(page, "-1");
		// Where it is taken it stays at the edge, in cells of each size and among the values.
		for (let n = 0; n < 9; n++) {
			for (let i = 0; i < 3; i++) await page.keyboard.press("+");
			await expect.poll(last).toBeGreaterThan(0);
			await expect(page.locator("[data-slot=array-gap]")).toHaveCount(0);
		}
	});

	test("whoever draws beyond its end has its last value too", async ({
		page,
	}) => {
		await opens(page, "offsets");
		const box = await boxOfLine(page);
		await page.mouse.move(box.x + box.width / 2, box.y + 50);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width + 4, box.y + 60, { steps: 3 });
		await page.mouse.up();
		await expect(here(page)).toHaveAttribute(
			"aria-label",
			"2099999993, at 299999999",
		);
	});

	test("where it only rises the value under the pointer is told, and none beside it", async ({
		page,
	}) => {
		await opens(page, "offsets");
		await expect.poll(() => inkAt(page, 0.99)).toBeGreaterThan(0);
		const box = await boxOfLine(page);
		const unit = box.width / 300_000_000;
		for (const x of [0.2, 0.5, 0.8]) {
			await page.mouse.move(box.x + x * box.width, box.y + 100);
			const place = pointed(page).locator("span:not(.invisible)").first();
			const off = async () => {
				const [from, to] = ((await place.textContent()) ?? "")
					.replaceAll(",", "")
					.split("–")
					.map(Number);
				return Math.abs(((from + to) / 2) * unit - x * box.width);
			};
			await expect.poll(off).toBeLessThan(1.5);
		}
	});

	test("where nothing has come yet that is seen at once, and not one stroke for all of it", async ({
		page,
	}) => {
		await opens(page, "training", "signal");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		await goTo(page, "1500000:1500099");
		await expect(page.locator("[data-slot=array-gap]")).toHaveCount(1);
		for (const x of [0.1, 0.5, 0.9]) expect(await inkAt(page, x)).toBe(0);
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = undefined;
		});
		// Nobody asks anew: what was held comes, or what is asked for next.
		await goTo(page, "1500000:1500200");
		await expect.poll(() => inkAt(page, 0.5)).toBeGreaterThan(0);
		await expect(page.locator("[data-slot=array-gap]")).toHaveCount(0);
		// And with one step of a key that leads far away.
		await page.keyboard.press("Escape");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		await page.keyboard.press("ControlOrMeta+End");
		await expect(page.locator("[data-slot=array-gap]")).toHaveCount(1);
	});

	test("what could not be read is said as long as somebody is there, and not where all is seen again", async ({
		page,
	}) => {
		const fails = (how: boolean) =>
			page.evaluate((how) => {
				if (window.arrayDev) window.arrayDev.fails = how;
			}, how);
		const again = page.getByRole("button", { name: "Read it again" });
		await opens(page, "training", "signal");
		await fails(true);
		await goTo(page, "1500000:1500099");
		await expect(again).toBeVisible();
		await fails(false);
		await page.keyboard.press("Escape");
		await expect(again).toBeVisible();
		await page.keyboard.press("0");
		await expect(again).toHaveCount(0);
	});

	test("what stands in for a part of it does not go back into what is there", async ({
		page,
	}) => {
		await page.addInitScript(() => {
			const all: number[][] = [];
			Object.assign(window, { strokes: all });
			const { beginPath, lineTo } = CanvasRenderingContext2D.prototype;
			CanvasRenderingContext2D.prototype.beginPath = function () {
				all.push([]);
				beginPath.call(this);
			};
			CanvasRenderingContext2D.prototype.lineTo = function (x, y) {
				all.at(-1)?.push(x);
				lineTo.call(this, x, y);
			};
		});
		await opens(page, "training", "signal");
		await goTo(page, "1230000:1231999");
		// Its values are here from one edge to the other.
		const box = await boxOfLine(page);
		for (const x of [0.01, 0.5, 0.99]) {
			await page.mouse.move(box.x + x * box.width, box.y + 50);
			await expect(pointed(page)).toHaveText(/^1,2[23]\d,\d{3}/);
		}
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		await goTo(page, "1226000:1235999");
		await expect(here(page)).toHaveAttribute("aria-label", /, at 1226000$/);
		const strokes = await page.evaluate(
			() => (window as unknown as { strokes: number[][] }).strokes,
		);
		/** The last one that goes over the pane: of what is here, and of what stands in on both sides of it. */
		const stroke = strokes.filter(({ length }) => length > 200).at(-1) ?? [];
		expect(stroke[0]).toBeLessThan(100);
		expect(stroke.at(-1)).toBeGreaterThan(600);
		expect(stroke.filter((x, i) => i > 0 && x < stroke[i - 1])).toEqual([]);
	});

	test("a press whose place is not known yet is nothing any more once somebody has gone on", async ({
		page,
	}) => {
		const holds = (how?: "all") =>
			page.evaluate((how) => {
				if (window.arrayDev) window.arrayDev.holds = how;
			}, how);
		/** The place at the pointer, once it is known. */
		const known = pointed(page).locator("span:not(.invisible)").first();
		const taken = page.getByRole("gridcell", { selected: true });
		await opens(page, "needles", "trace");
		await goTo(page, "1000");
		await expect(here(page)).toHaveAttribute("aria-label", /, at 1000$/);
		const box = await boxOfLine(page);
		const at = (nth: number) => box.x + ((nth + 0.5) / 2_000_000) * box.width;
		/** The two that stand out, one under and one over the others. */
		const [low, top] = [
			[at(300_077), box.y + box.height - 60],
			[at(1_234_567), box.y + 40],
		] as const;
		const presses = async ([x, y]: readonly [x: number, y: number]) => {
			await holds("all");
			await page.mouse.click(x, y);
			// What was taken before would be copied as what has just been pressed on.
			await expect(taken).toHaveCount(0);
		};
		const comes = async () => {
			await holds();
			await expect(known).toHaveText(/^[\d,–]{7,}$/);
			await page.waitForTimeout(50);
		};
		await presses(top);
		await page.keyboard.press("ArrowRight");
		const where = /, at 1000$/;
		await expect(here(page)).toHaveAttribute("aria-label", where);
		await comes();
		await expect(here(page)).toHaveAttribute("aria-label", where);
		await presses(low);
		await page.keyboard.press("Escape");
		await comes();
		await expect(taken).toHaveCount(0);
		// Who goes on drawing takes from there to there, whatever stands out at its beginning.
		await holds("all");
		await page.mouse.move(...top);
		await page.mouse.down();
		await page.mouse.move(at(1_334_567), box.y + 100);
		await page.mouse.up();
		const copy = page.getByRole("button", {
			name: /^Copy (99|10\d),\d{3} values$/,
		});
		await expect(copy).toBeVisible();
		await comes();
		await expect(copy).toBeVisible();
		// And who waits has the value that was told there.
		await presses([at(1_500_000), box.y + box.height - 2]);
		await comes();
		await expect(taken).toHaveCount(1);
		const told = (await known.textContent())?.replaceAll(",", "");
		expect(await here(page).getAttribute("aria-label")).toMatch(
			new RegExp(`, at ${told}$`),
		);
	});

	test("one of many that share a pixel has its name too, and only once its place is known that is asked for", async ({
		page,
	}) => {
		await opens(page, "reads", "coverage");
		const box = await boxOfLine(page);
		const names = () =>
			page.evaluate(
				() =>
					window.arrayDev?.asked.filter(({ name }) => name === "read_ids")
						.length ?? 0,
			);
		const before = await names();
		for (let n = 0; n < 30; n++)
			await page.mouse.move(box.x + n * 20, box.y + 50);
		await page.mouse.move(
			box.x + (123_456 / 200_000) * box.width + 2,
			box.y + 50,
		);
		await expect(pointed(page)).toHaveText("read-123456123,45640");
		expect((await names()) - before).toBeLessThan(4);
	});

	test("a press whose place cannot be found says so, and finds it with another", async ({
		page,
	}) => {
		const fails = (how: boolean) =>
			page.evaluate((how) => {
				if (window.arrayDev) window.arrayDev.fails = how;
			}, how);
		const again = page.getByRole("button", { name: "Read it again" });
		await opens(page, "needles", "trace");
		const box = await boxOfLine(page);
		await fails(true);
		// On a peak: anywhere else all are taken that share the pixel, and there is no place to be looked for.
		await page.mouse.click(
			box.x + ((1_234_567 + 0.5) / 2_000_000) * box.width + 1,
			box.y + 20,
		);
		await expect(again).toBeVisible();
		await expect(here(page)).toHaveCount(0);
		await fails(false);
		await again.click();
		await expect(here(page)).toHaveAttribute("aria-label", /at 1234567$/);
		await expect(again).toHaveCount(0);
	});

	test("asks for the names of those that are named, and of no others", async ({
		page,
	}) => {
		await opens(page, "lines", "coverage");
		await expect.poll(() => inkAt(page, 0.99)).toBeGreaterThan(0);
		const names = () =>
			page.evaluate(
				() =>
					window.arrayDev?.asked.filter(({ name }) => name === "read_ids")
						.length,
			);
		expect(await names()).toBe(1);
		await pointsTo(page, 31_234, 50_000);
		await expect(pointed(page)).toHaveText(/^read-3123431,234/);
		expect(await names()).toBeLessThan(4);
		// The numbers have them beside them again.
		await numbers(page);
		await expect(page.getByRole("rowheader").first()).toHaveText(/read-\d+$/);
	});

	test("comes in from before the edge, and goes on beyond the other", async ({
		page,
	}) => {
		await opens(page, "training", "loss");
		await goes(page, "12000");
		for (let i = 0; i < 40; i++) await page.keyboard.press("+");
		await line(page).hover();
		// A value is 40 pixels wide: wherever it has been moved to, there is no gap at an edge.
		for (let i = 0; i < 6; i++) {
			await page.mouse.wheel(7, 0);
			await expect.poll(() => inkAt(page, 0.001)).toBeGreaterThan(0);
			await expect.poll(() => inkAt(page, 0.999)).toBeGreaterThan(0);
		}
	});

	test("from one part that is here to another no line goes over what is not", async ({
		page,
	}) => {
		await page.goto("/?array=training");
		await page.getByRole("option", { name: "step" }).click();
		await expect(page.getByRole("button", { name: "Line" })).toBeVisible();
		await goes(page, "15500");
		await expect(here(page)).toHaveAttribute("aria-label", "155000, at 15500");
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.holds = "all";
		});
		await page.getByRole("button", { name: "Line" }).click();
		await expect(line(page)).toBeVisible();
		await expect.poll(() => inkAt(page, 15_600 / 20_000)).toBeGreaterThan(0);
		expect(await inkAt(page, 0.4)).toBe(0);
		await expect(page.locator("[data-slot=array-gap]").first()).toBeVisible();
	});

	test("all that is taken is seen also in the middle of millions", async ({
		page,
	}) => {
		await opens(page, "training", "signal");
		await goes(page, "1500000");
		for (let i = 0; i < 50; i++) await page.keyboard.press("+");
		await page.keyboard.press("ControlOrMeta+a");
		await expect(
			page.getByRole("button", { name: "Copy 3,000,000 values" }),
		).toBeVisible();
		await expect(
			page.getByRole("columnheader", { name: "1,500,000", exact: true }),
		).toHaveCount(1);
		const [run, all] = [
			await page.locator("[data-slot=array-run]").boundingBox(),
			await line(page).boundingBox(),
		];
		if (!run || !all) throw new Error("Nothing is taken.");
		expect(run.x).toBeLessThanOrEqual(all.x);
		expect(run.x + run.width).toBeGreaterThanOrEqual(all.x + all.width);
	});

	test("what is no number is called as in the file, and a line is called that", async ({
		page,
	}) => {
		await opens(page, "profile");
		const box = await line(page).boundingBox();
		if (!box) throw new Error("There is no line.");
		// The first nan has its sign at the foot.
		await page.mouse.move(
			box.x + (10.5 / 1534) * box.width,
			box.y + box.height - 1,
		);
		await expect(pointed(page)).toHaveText("10nan");
		await expect(grid(page)).toHaveAccessibleName(/a line of its values$/);
	});

	test("in a high pane the numbers go on from what was in its middle", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1000, height: 1100 });
		await opens(page, "profile");
		await goes(page, "700");
		for (let i = 0; i < 12; i++) await page.keyboard.press("+");
		await page.keyboard.press("Escape");
		await expect(here(page)).toHaveCount(0);
		await numbers(page);
		await expect(line(page)).toHaveCount(0);
		await expect(
			page.getByRole("rowheader", { name: "700", exact: true }),
		).toBeInViewport();
	});

	test("who was at a place is there again when the file has more of them", async ({
		page,
	}) => {
		await opens(page, "log", "loss");
		await goes(page, "2500");
		await expect(here(page)).toHaveAttribute("aria-label", /at 2500$/);
		await page.evaluate(() => {
			if (window.arrayDev) window.arrayDev.version = 2;
		});
		await page.getByRole("option", { name: "step" }).click();
		await expect(page.getByText("The file has changed")).toBeVisible();
		await expect(page.getByRole("option", { name: "loss" })).toContainText(
			"3,500",
		);
		await page.getByRole("option", { name: "loss" }).click();
		await expect(line(page)).toBeVisible();
		await expect(here(page)).toHaveAttribute("aria-label", /at 2500$/);
	});
});

test.describe("each value is at its place", () => {
	test.use({ baseURL: DEV, viewport: { width: 1000, height: 520 } });
	const studio = (file: "lines" | "profile" | "training") =>
		standIn(file, {
			wait: 0,
			slow: 0,
			state: "current",
			notes: [],
			isUnsummed: false,
			more: 0,
			version: () => 1,
		});
	/** Those of these values, by their places, that have no ink where the numbers of the scale and the spot of one of them say it has to be. */
	const missing = (
		page: Page,
		values: readonly number[],
		unit: number,
		/** Where the first one stands, in pixels from the left edge of the line. */
		first: number,
	) =>
		line(page).evaluate(
			(at: HTMLCanvasElement, { values, unit, first }) => {
				const box = at.getBoundingClientRect();
				const all = [
					...document.querySelectorAll<HTMLElement>("[data-slot=array-tick]"),
				].map((one) => ({
					y: one.getBoundingClientRect().top - box.top,
					value: Number(one.textContent?.replaceAll(",", "")),
				}));
				const [a, b] = [all[0], all[all.length - 1]];
				const { data } = at
					.getContext("2d")
					?.getImageData(0, 0, at.width, at.height) ?? { data: [] };
				const hasInk = (x: number, y: number) =>
					[-2, -1, 0, 1, 2].some((down) =>
						[-1, 0, 1].some((right) => {
							const [column, row] = [
								Math.floor(x) + right,
								Math.floor(y) + down,
							];
							return (
								column >= 0 &&
								column < at.width &&
								data[(row * at.width + column) * 4 + 3] > 40
							);
						}),
					);
				let seen = 0;
				const missing = values.flatMap((value, nth) => {
					const x = first + nth * unit;
					if (!Number.isFinite(value) || x < 0 || x > box.width) return [];
					seen++;
					const y =
						a.y + ((value - a.value) * (b.y - a.y)) / (b.value - a.value);
					return hasInk(x, Math.min(Math.max(y, 0), box.height)) ? [] : [nth];
				});
				return { seen, missing };
			},
			{ values, unit, first },
		);
	for (const [file, name, size] of [
		["lines", "two", 2],
		["lines", "nine", 9],
		["profile", "", 1534],
		["training", "loss", 20_000],
	] as const)
		test(`of ${size}, all of them and a few`, async ({ page }) => {
			const values: number[] = [];
			for (let from = 0; from < size; from += 1000) {
				const { values: some } = await studio(file).read({
					name,
					at: [],
					from,
					limit: 1000,
					left: 0,
					across: 1,
					summary: false,
				});
				for (const [text] of some) values.push(Number(text));
			}
			await opens(page, file, name);
			await expect
				.poll(() => inkAt(page, (size - 0.5) / size))
				.toBeGreaterThan(0);
			const box = await line(page).boundingBox();
			if (!box) throw new Error("There is no line.");
			const unit = box.width / size;
			expect(await missing(page, values, unit, unit / 2)).toEqual({
				seen: values.filter(Number.isFinite).length,
				missing: [],
			});
			if (size < 20) return;
			// As large as it can be a value is 40 pixels wide.
			const at = Math.floor(size * 0.61);
			await goes(page, String(at));
			for (let i = 0; i < 50; i++) await page.keyboard.press("+");
			const spot = await page
				.locator("[data-slot=array-spot]")
				.first()
				.boundingBox();
			// The numbers of its scale are longer now, and it begins further to the right.
			const now = await line(page).boundingBox();
			if (!spot || !now) throw new Error("It is not at a value.");
			const large = await missing(
				page,
				values,
				40,
				spot.x + 4 - now.x - at * 40,
			);
			expect(large.missing).toEqual([]);
			expect(large.seen).toBeGreaterThan(12);
		});
});
