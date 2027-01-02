// The viewer of arrays (src/viewers/array) with values as real files have them: near to each other and far from nothing, with one that
// stands far out, with gaps; and a picture that keeps its place, whatever happens to the pane.
import { expect, type Page, test } from "@playwright/test";
import {
	briefly,
	endText,
	formOf,
	layOf,
	meanIn,
	meanText,
	partText,
	shownOf,
	ticksOf,
} from "../src/viewers/array/array";
import { namesOf } from "../src/viewers/array/names";
import { DEV, ratio, themes } from "./components-page";

test.use({ baseURL: DEV });

const grid = (page: Page) => page.locator("[data-slot=array-values]");
const numbersOf = (page: Page, role: "rowheader" | "columnheader") =>
	grid(page)
		.getByRole(role)
		.evaluateAll((all) =>
			all.map((one) => Number(one.textContent?.replace(/\D/g, ""))),
		);

/** Beside names of the rows, such as "850RNA-851". */
const numbersOfRows = (page: Page) =>
	grid(page)
		.getByRole("rowheader")
		.evaluateAll((all) =>
			all.map((one) =>
				Number((one.textContent ?? "").split("RNA")[0].replace(",", "")),
			),
		);

test.describe("no number is shown for another", () => {
	test("no digit before the point is a 0 that the value does not have", () => {
		expect(
			["12345.678", "99996.4", "-45678.9", "1234.5"].map((n) => endText(n)),
		).toEqual(["12,346", "99,996", "-45,679", "1,235"]);
		expect(
			["0.25", "5.0", "-0.123456", "1e+20", "3.2e-07"].map((n) => endText(n)),
		).toEqual(["0.25", "5", "-0.1235", "1.00e+20", "3.20e-7"]);
	});
	test("values that lie near to each other are told apart", () => {
		expect([1013.2498, 1013.2512].map((n) => briefly(n, 1e-4))).toEqual([
			"1,013.2498",
			"1,013.2512",
		]);
		expect(briefly(1609459364.25, 10)).toBe("1,609,459,364");
		expect(briefly(1609459364.25)).toBe("1.61e+9");
	});
	test("a mean is as exact as what the values stray from it, also where that is little", () => {
		expect(meanText(1013.2512, 0.0005)).toBe("1,013.251200 ± 5.00e-4");
		expect(meanText(0.99999, 0.0001)).toBe("0.999990 ± 1.00e-4");
		expect(meanText(12345.678, 0)).toBe("12,345.678 ± 0");
		expect(meanText(1e-9, 2e-8)).toBe("1.00e-9 ± 2.00e-8");
	});
	test("whole numbers have all of their digits, also where a gap among them made them floats", () => {
		const all = ["48123456.0", "nan", "48123493.0", "1234.0"];
		const form = formOf("float64", all);
		expect(all.map((one) => shownOf(one, form))).toEqual([
			"48123456.0",
			"nan",
			"48123493.0",
			"1234.0",
		]);
		expect(endText("48123456.0")).toBe("48,123,456");
		// A float has no more of them than this: its digits would be made up.
		expect(shownOf("1e+20", formOf("float64", ["1e+20"]))).toBe("1.000e+20");
		expect(shownOf("48123456.5", formOf("float64", ["48123456.5"]))).toBe(
			"4.812e+7",
		);
		// The scale beside them is written as they are.
		expect(ticksOf(48_123_456, 48_150_000, 3).map(({ text }) => text)).toEqual([
			"48,130,000",
			"48,140,000",
			"48,150,000",
		]);
		expect(
			ticksOf(1013.249985, 1013.250015, 3).map(({ text }) => text),
		).toEqual(["1,013.24999", "1,013.25000", "1,013.25001"]);
	});
	test("the mean of values that lie near to each other is as exact as that", () => {
		expect(meanIn(1013.250012, "1013.24998", "1013.25005")).toBe(
			"1,013.250012",
		);
		expect(meanIn(0.43219, "0.1", "0.9")).toBe("0.4322");
	});
	test("where all are the same that one is written as it is", () => {
		expect(
			["12345.678", "-1234567.25", "0.1", "48123456.0", "1e-05"].map((one) =>
				endText(one, 0),
			),
		).toEqual(["12,345.678", "-1,234,567.25", "0.1", "48,123,456", "1e-05"]);
	});
	test("nearly all of them are not all", () => {
		expect(
			[1, 99_999, 100_000, 51_400].map((n) => partText(n, 100_000)),
		).toEqual([undefined, "> 99 %", "100 %", "51 %"]);
	});
	test("a few that are true are not none, and nearly all are not all", () => {
		expect(
			[1 / 4096, 0.5, 1 - 1 / 4096, 0, 1].map((n) =>
				meanIn(n, "false", "true"),
			),
		).toEqual(["< 0.1 %", "50 %", "> 99.9 %", "0 %", "100 %"]);
	});
});

test("a drawing whose cells are no squares keeps its rows when the pane is lower", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1300, height: 820 });
	await page.goto("/?array=embeddings");
	await page.getByRole("button", { name: "Picture" }).click();
	await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
	await page.getByLabel("Go to a place").fill("850:1250, 100:400");
	await page.keyboard.press("Enter");
	const rows = () => numbersOfRows(page);
	await expect.poll(rows).toEqual(expect.arrayContaining([850, 1250]));
	// The columns fill the pane as before, and only the rows are less high.
	await page.setViewportSize({ width: 1300, height: 520 });
	await page.waitForTimeout(400);
	expect(await rows()).toEqual(expect.arrayContaining([850, 1250]));
});

test("in a pane without room for it nothing is left of the drawing", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1000, height: 600 });
	await page.goto("/?array=pairs");
	const picture = page.locator("[data-slot=array-picture]");
	const size = () =>
		picture.evaluateAll((all) =>
			all.map((one) => (one as HTMLCanvasElement).height).join(),
		);
	await expect.poll(size).toMatch(/^[1-9]/);
	await page.setViewportSize({ width: 1000, height: 120 });
	await expect.poll(size).toMatch(/^0?$/);
	await page.setViewportSize({ width: 1000, height: 600 });
	await expect.poll(size).toMatch(/^[1-9]/);
});

test("another file in the same pane is shown from its beginning", async ({
	page,
}) => {
	await opens(page, "odd", "counts");
	await page.getByLabel("Go to a place").fill("250, 3");
	await page.keyboard.press("Enter");
	await expect(
		grid(page).getByRole("rowheader", { name: "250" }),
	).toBeVisible();
	const first = page.getByRole("option").first();
	await expect(first).toHaveAttribute("aria-selected", "false");
	await page.evaluate(() => window.arrayDev?.other?.());
	await expect(first).toHaveAttribute("aria-selected", "true");
	await page.getByRole("option", { name: "counts" }).click();
	await expect(grid(page).getByRole("rowheader").first()).toHaveText("0");
});

for (const [width, height] of [
	[1300, 520],
	[700, 820],
])
	test(`a picture that was made larger stays at its place when the pane is ${width} by ${height}`, async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1300, height: 820 });
		await page.goto("/?array=heads");
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await page.getByLabel("Go to a place").fill("0, 840:870, 850:880");
		await page.keyboard.press("Enter");
		const isIn = async () => {
			const [rows, columns] = [
				await numbersOf(page, "rowheader"),
				await numbersOf(page, "columnheader"),
			];
			return (
				rows.length > 2 &&
				columns.length > 2 &&
				rows.every((n) => n >= 800 && n < 910) &&
				columns.every((n) => n >= 780 && n < 950)
			);
		};
		await expect.poll(isIn).toBe(true);
		await page.setViewportSize({ width, height });
		// It stands there, and not only on the way.
		await page.waitForTimeout(400);
		expect(await isIn()).toBe(true);
		const box = await page.locator("[data-slot=array-frame]").boundingBox();
		const pane = await grid(page).boundingBox();
		if (!box || !pane) throw new Error("no frame");
		expect(box.x).toBeGreaterThan(pane.x);
		expect(box.y).toBeGreaterThan(pane.y);
		expect(box.x + box.width).toBeLessThan(pane.x + pane.width);
		expect(box.y + box.height).toBeLessThan(pane.y + pane.height);
	});

test("whoever presses a button of the drawing with the keys is in the drawing then", async ({
	page,
}) => {
	await page.goto("/?array=pairs");
	await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
	await page.getByLabel("Go to a place").fill("10:20, 10:20");
	await page.keyboard.press("Enter");
	await page.keyboard.press("0");
	await page.getByRole("button", { name: "Zoom to the selection" }).focus();
	await page.keyboard.press("Enter");
	await expect(grid(page)).toBeFocused();
	await page.getByRole("button", { name: /^Zoom out/ }).focus();
	await page.keyboard.press("Enter");
	await expect(grid(page)).toBeFocused();
});

test("a part that does not come is told, and is not being read for ever", async ({
	page,
}) => {
	await page.goto("/?array=embeddings");
	await grid(page).getByText("0.8720").click();
	await page.evaluate(() => {
		if (window.arrayDev) window.arrayDev.fails = true;
	});
	await page.keyboard.press("ControlOrMeta+End");
	await expect(
		page
			.getByRole("status")
			.filter({ hasText: "The file is missing or cannot be read." }),
	).toHaveCount(1);
	await expect(page.locator("[role=gridcell][aria-label]")).toHaveAttribute(
		"aria-label",
		"Not read, at 1401, 511",
	);
});

test("no list of names stands beside the rows where another one fits them as well", () => {
	const text = (name: string) => ({
		name,
		dtype: "text",
		shape: [50],
		size: 50,
		bytes: 0,
	});
	const matrix = (columns: number) => ({
		name: "x",
		dtype: "float32",
		shape: [50, columns],
		size: 50 * columns,
		bytes: 0,
	});
	const both = [text("genes"), text("samples")];
	expect(namesOf(both, matrix(50))).toBeUndefined();
	expect(namesOf(both.slice(1), matrix(50))?.name).toBe("samples");
	// Two lists of as many names as there are rows are both of these, where the columns are others.
	expect(namesOf(both, matrix(12))?.name).toBe("genes");
});

const summary = (page: Page) => page.locator("[data-slot=array-summary]");
const opens = async (page: Page, query: string, name: string) => {
	await page.goto(`/?array=${query}`);
	await page.getByRole("option", { name }).click();
};
/** One pixel of the picture or the line, at these shares of its width and height. */
const pixelAt = (page: Page, slot: string, x: number, y: number) =>
	page.locator(`[data-slot=${slot}]`).evaluate(
		(at, [x, y]) => {
			const canvas = at as HTMLCanvasElement;
			const { data } = canvas
				.getContext("2d")
				?.getImageData(
					Math.min(Math.floor(x * canvas.width), canvas.width - 1),
					Math.min(Math.floor(y * canvas.height), canvas.height - 1),
					1,
					1,
				) ?? { data: [] };
			return [...data];
		},
		[x, y],
	);

test.describe("what is missing", () => {
	test.use({ viewport: { width: 1000, height: 520 } });
	test("is not in the mean of those that share a pixel", async ({ page }) => {
		await opens(page, "real", "gaps");
		const line = page.locator("[data-slot=array-line]");
		await expect(line).toBeVisible();
		const box = await line.boundingBox();
		if (!box) throw new Error("no line");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		// They are 10 and 20 by turns, with a gap after each.
		const told = page.locator("[data-slot=array-pointed]");
		await expect(told).toHaveText(/\dmean 1510 to 206 nan$/);
	});
	test("has its sign also where it is one alone among millions", async ({
		page,
	}) => {
		await opens(page, "ends", "gap");
		await expect(summary(page)).toContainText("1 nan");
		const line = page.locator("[data-slot=array-line]");
		const inks = () =>
			line.evaluate((at) => {
				const canvas = at as HTMLCanvasElement;
				const { data } = canvas
					.getContext("2d")
					?.getImageData(0, canvas.height - 1, canvas.width, 1) ?? {
					data: [],
				};
				const own: number[] = [];
				for (let x = 0; x < canvas.width; x++)
					if (data[x * 4 + 3] > 60) own.push(x / canvas.width);
				return own;
			});
		await expect.poll(async () => (await inks()).length).toBeGreaterThan(0);
		for (const x of await inks())
			expect(x).toBeCloseTo(1_200_000 / 3_000_321, 1);
	});
	test("is a share of all, and where there is nothing else but 0 that is not counted twice", async ({
		page,
	}) => {
		await page.goto("/?array=broken");
		await expect(summary(page)).toContainText("6,016 nan 47 %");
		await opens(page, "real", "nothing");
		await expect(summary(page)).toContainText("286 nan 14 %");
		await expect(summary(page)).not.toContainText("zero");
	});
	test("and what is infinite takes the colour from nobody where there are few", async ({
		page,
	}) => {
		await opens(page, "ends", "endless");
		await page.getByRole("button", { name: "Picture" }).click();
		await expect(summary(page)).toContainText(/inf/);
		const at = (x: number) => pixelAt(page, "array-picture", x, 0.5);
		await expect.poll(async () => (await at(5 / 6))[3]).toBe(255);
		await expect
			.poll(async () => (await at(1 / 2)).join())
			.toBe((await at(5 / 6)).join());
		expect(await at(1 / 6)).not.toEqual(await at(5 / 6));
	});
});

for (const [name, isBlue] of [
	["high", false],
	["low", true],
] as const)
	test(`one that stands far out has the strongest colour on its side: ${name}`, async ({
		page,
	}) => {
		await opens(page, "outlier&theme=light", name);
		await page.getByRole("button", { name: "Picture" }).click();
		const places = page.getByLabel("Go to a place");
		await places.fill("98:103, 75:80");
		await page.keyboard.press("Enter");
		// It is at 100, 77: in the middle of these.
		const reds = async () => {
			const box = await page.locator("[data-slot=array-frame]").boundingBox();
			const all = await page.locator("[data-slot=array-picture]").boundingBox();
			if (!box || !all) return 0;
			const [r, , b] = await pixelAt(
				page,
				"array-picture",
				(box.x + box.width / 2 - all.x) / all.width,
				(box.y + box.height / 2 - all.y) / all.height,
			);
			return r - b;
		};
		if (isBlue) await expect.poll(reds).toBeLessThan(-80);
		else await expect.poll(reds).toBeGreaterThan(60);
	});

for (const { theme, name: look } of themes)
	test(`the numbers are read on the strongest colours that they have under them (${look})`, async ({
		page,
	}) => {
		await page.goto(`/?array=embeddings&theme=${theme}`);
		const ends = summary(page).getByRole("button");
		await expect(ends).toHaveCount(2);
		for (const nth of [0, 1]) {
			await ends.nth(nth).click();
			const at = page.locator("[role=gridcell][aria-selected=true]");
			await expect(at).toHaveText(/^-?[56]\.\d+$/);
			const read = await at.evaluate((one) => {
				const { color, backgroundColor } = getComputedStyle(one);
				return { color, layers: [backgroundColor] };
			});
			expect(read.layers[0]).toMatch(/^rgb\(/);
			expect(ratio(read.color, read.layers)).toBeGreaterThanOrEqual(4.5);
		}
	});

test("how large a block is that is told of any, also where it has no mean", async ({
	page,
}) => {
	const says = (words: string) =>
		expect(
			page.getByRole("status").filter({ hasText: words }).first(),
		).toBeAttached();
	await page.goto("/?array=embeddings");
	await expect(summary(page)).toBeVisible();
	await grid(page).focus();
	await page.keyboard.press("ControlOrMeta+a");
	await says("1,402 × 512");
	await page.getByRole("option", { name: "ids" }).click();
	await grid(page).focus();
	// The last row is the one that somebody was at.
	await page.keyboard.press("Shift+ArrowUp");
	await page.keyboard.press("Shift+ArrowUp");
	await says("3 values");
});

test("two ends with all of their digits stand apart from what is beside them", async ({
	page,
}) => {
	for (const [name, most] of [
		["big", "9,007,199,256,633,634"],
		["farthest", "9,223,372,036,854,775,807"],
	]) {
		await opens(page, "odd", name);
		const second = summary(page).getByText(most, { exact: true });
		const mean = summary(page).getByText(/±/);
		const [one, other] = [await second.boundingBox(), await mean.boundingBox()];
		if (!one || !other) throw new Error("not there");
		const isUnder = other.y >= one.y + one.height;
		expect(isUnder || other.x >= one.x + one.width, name).toBe(true);
	}
});

test("the key has the colours that the values have, also where one stands far out", async ({
	page,
}) => {
	await page.goto("/?array=outlier&theme=light");
	const key = page.locator("[data-slot=array-key]");
	await expect(key).toHaveCount(40);
	// All values but one are in the first bar, and there are as many below nothing as above it: blue ones and red ones.
	const colours = await key
		.first()
		.evaluate((one) =>
			[
				...getComputedStyle(one).backgroundImage.matchAll(
					/rgb\((\d+), (\d+), (\d+)\)/g,
				),
			].map(([, r, , b]) => Number(r) - Number(b)),
		);
	expect(Math.min(...colours)).toBeLessThan(-10);
	expect(Math.max(...colours)).toBeGreaterThan(50);
	// Those between the two ends are there too, and from the one to the other they never turn back.
	expect(new Set(colours).size).toBeGreaterThan(5);
	expect(colours).toEqual([...colours].sort((a, b) => a - b));
	// The bar has all of them in it: it has the colour of none, not of its middle either.
	const bars = await key.evaluateAll((all) =>
		all.map(({ previousElementSibling: bar }) =>
			bar instanceof HTMLElement ? bar.style.backgroundColor : "no bar",
		),
	);
	expect(new Set(bars)).toEqual(new Set([""]));
});

test("an array with no planes has no values, and the keys for planes are not taken where there are none", async ({
	page,
}) => {
	const shape = [0, 3, 4];
	expect(
		layOf({ name: "", dtype: "float32", shape, size: 0, bytes: 0 }).size,
	).toBe(0);
	await page.goto("/?array=pairs");
	await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
	await page.evaluate(() =>
		addEventListener("keydown", ({ key }) => {
			document.title = key;
		}),
	);
	await grid(page).focus();
	await page.keyboard.press("Alt+PageUp");
	await expect(page).toHaveTitle("PageUp");
});

test("what somebody has made larger is there again when the pane is as high as before", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1300, height: 820 });
	await page.goto("/?array=pairs");
	await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
	await page.getByLabel("Go to a place").fill("4:10, 52:58");
	await page.keyboard.press("Enter");
	const frame = page.locator("[data-slot=array-frame]");
	await expect(frame).toBeVisible();
	await page.waitForTimeout(300);
	const before = await frame.boundingBox();
	// A panel under it is opened in two steps, and closed.
	for (const height of [600, 420, 820]) {
		await page.setViewportSize({ width: 1300, height });
		await page.waitForTimeout(300);
	}
	const after = await frame.boundingBox();
	if (!before || !after) throw new Error("no frame");
	for (const side of ["x", "y", "width", "height"] as const)
		expect(Math.abs(after[side] - before[side]), side).toBeLessThan(2);
	// Once somebody has moved it, it stays where they have moved it to.
	await page.setViewportSize({ width: 1300, height: 420 });
	await page.waitForTimeout(300);
	await grid(page).hover();
	await page.mouse.wheel(0, 2000);
	await page.waitForTimeout(200);
	await page.setViewportSize({ width: 1300, height: 820 });
	await page.waitForTimeout(300);
	expect(Math.max(...(await numbersOf(page, "rowheader")))).toBeGreaterThan(55);
});

/** How far the middle of what was framed is from the middle of the pane. */
const offMiddle = async (page: Page) => {
	const frame = await page.locator("[data-slot=array-frame]").boundingBox();
	const pane = await page.locator("[data-slot=array-picture]").boundingBox();
	if (!frame || !pane) throw new Error("no frame");
	return {
		x: frame.x + frame.width / 2 - (pane.x + pane.width / 2),
		y: frame.y + frame.height / 2 - (pane.y + pane.height / 2),
	};
};
for (const [what, sizes] of [
	[
		"low, and made narrower at once",
		[
			[1300, 420],
			[600, 420],
			[1300, 420],
		],
	],
	[
		"made narrower in steps",
		[
			[1300, 820],
			[1150, 820],
			[1000, 820],
			[850, 820],
			[750, 820],
			[650, 820],
			[550, 820],
			[1300, 820],
		],
	],
	[
		"narrow, and made lower in steps",
		[
			[700, 860],
			[700, 800],
			[700, 720],
			[700, 640],
			[700, 540],
			[700, 480],
			[700, 860],
		],
	],
] as const)
	test(`what was in the middle of a picture stays there when the pane is ${what}`, async ({
		page,
	}) => {
		const [[width, height], ...others] = sizes;
		await page.setViewportSize({ width, height });
		await page.goto("/?array=pairs");
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await page.getByLabel("Go to a place").fill("30:36, 30:36");
		await page.keyboard.press("Enter");
		await expect(page.locator("[data-slot=array-frame]")).toBeVisible();
		await page.waitForTimeout(300);
		const before = await offMiddle(page);
		for (const [width, height] of others) {
			await page.setViewportSize({ width, height });
			await page.waitForTimeout(150);
			const after = await offMiddle(page);
			for (const side of ["x", "y"] as const)
				expect(
					Math.abs(after[side] - before[side]),
					`${side} at ${width} by ${height}`,
					// A bar for the columns comes and goes under it.
				).toBeLessThan(8);
		}
	});

for (const [role, before, after] of [
	["columnheader", [1300, 520], [500, 520]],
	["rowheader", [560, 1200], [560, 600]],
] as const)
	test(`a picture that fills its pane on one side alone keeps its own middle on the other (${role})`, async ({
		page,
	}) => {
		await page.setViewportSize({ width: before[0], height: before[1] });
		await page.goto("/?array=pairs");
		await expect(page.locator("[data-slot=array-picture]")).toBeVisible();
		await grid(page).focus();
		await page.keyboard.press("=");
		await page.keyboard.press("=");
		const ends = async () => {
			const all = await numbersOf(page, role);
			return [Math.min(...all), 63 - Math.max(...all)];
		};
		// All of them are in sight on this side, and there is room beside them.
		await expect.poll(ends).toEqual([0, 3]);
		await page.setViewportSize({ width: after[0], height: after[1] });
		await expect.poll(async () => (await ends())[0]).toBeGreaterThan(0);
		await page.waitForTimeout(200);
		const [first, last] = await ends();
		// A number stands at every fifth of them.
		expect(Math.abs(first - last)).toBeLessThan(6);
	});

test("the ends, the one under the pointer and the one that all are have the digits that tell them apart", async ({
	page,
}) => {
	await opens(page, "real", "pressure");
	// They lie between 1013.248 and 1013.252.
	const near = /^1,013\.2[45]\d{3,}$/;
	const ends = summary(page).getByRole("button");
	await expect(ends).toHaveText([near, near]);
	// And those of a bar under the pointer.
	await summary(page).getByRole("img").locator("> i").nth(20).hover();
	await expect(summary(page)).toContainText(
		/1,013\.2[45]\d{3,} to 1,013\.2[45]\d{3,}/,
	);
	const line = await page.locator("[data-slot=array-line]").boundingBox();
	if (!line) throw new Error("no line");
	// Several of them share a pixel, and the ends of these are as near to each other.
	await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2);
	await expect(page.locator("[data-slot=array-pointed]")).toContainText(
		/mean 1,?013\.2[45]\d{3,}.*1,013\.2[45]\d{3,} to 1,013\.2[45]\d{3,}$/,
	);
	// Few enough in sight that each is told by itself.
	await page.getByLabel("Go to a place").fill("100-140");
	await page.keyboard.press("Enter");
	await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2);
	await expect(
		page.locator("[data-slot=array-pointed] .text-chalk"),
	).toHaveText(near);
	await opens(page, "real", "same");
	await expect(page.getByText("All 12,345.678", { exact: true })).toBeVisible();
	// It is the same number where one is missing.
	await opens(page, "real", "nearly");
	await expect(summary(page)).toContainText("12,345.678");
	await expect(summary(page)).toContainText("1 nan");
});
