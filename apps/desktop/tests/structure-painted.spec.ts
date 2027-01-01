// What the drawing of a structure shows: the colours, the letters, the marks and the lines, against the record that it is made from
// (docs/design/design-system.md, sections 5.3 and 7).
import { expect, type Page, test } from "@playwright/test";
import {
	contrast,
	luminance,
	parseColour,
	type Rgb,
} from "../src/design-system/colour";
import { RECORDS, tracksOf } from "../src/viewers/structure/dev/records";
import { elementsOf } from "../src/viewers/structure/elements";
import { DEV } from "./components-page";

test.use({ baseURL: DEV, viewport: { width: 1000, height: 932 } });

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const drawing = (page: Page) =>
	page.getByRole("application", { name: /secondary structure$/ });
const base = (page: Page, position: number) =>
	drawing(page).locator(`circle[data-position="${position}"]`);
const readout = (page: Page) => page.locator("[data-slot=readout]");
const selection = (page: Page) => page.locator("[data-slot=selection]");
const tool = (page: Page, name: string) =>
	page.locator('[data-view="2D"]').getByRole("button", { name });
async function opens(page: Page, query: string) {
	await page.goto(`/?structure=${query}`);
	await expect(base(page, 1)).toBeVisible({ timeout: 30_000 });
}
/** The address of another record, as when the record of a tab changes. */
const becomes = (page: Page, query: string) =>
	page.evaluate((search) => {
		history.pushState(null, "", search);
		dispatchEvent(new PopStateEvent("popstate"));
	}, `/?structure=${query}`);

/** Every base as it is painted, with its letter. */
const paintedOf = (page: Page) =>
	drawing(page).evaluate((at) => {
		const bases = [
			...at.querySelectorAll<SVGCircleElement>("circle[data-position]"),
		];
		const letters = [
			...at.querySelectorAll<SVGTextElement>("[data-slot=letters] text"),
		];
		const middleOf = (one: Element) => {
			const { left, top, width, height } = one.getBoundingClientRect();
			return { x: left + width / 2, y: top + height / 2, width };
		};
		return bases.map((one, i) => ({
			fill: getComputedStyle(one).fill,
			dotted: getComputedStyle(one).strokeDasharray !== "none",
			at: middleOf(one),
			letter: letters[i]?.textContent ?? "",
			ink: letters[i] ? getComputedStyle(letters[i]).fill : "",
			letterAt: letters[i] && middleOf(letters[i]),
		}));
	});
/** The legend's own colours, and where on it each of them stands, from 0 to 1. */
const legendOf = async (page: Page) => {
	const css = await page
		.locator("[data-slot=legend] [style]")
		.evaluate((at) => getComputedStyle(at).backgroundImage);
	return [...css.matchAll(/(rgb\([^)]+\)) ([\d.]+)%/g)].map(
		([, colour, place]) => ({
			rgb: parseColour(colour).rgb,
			at: Number(place) / 100,
		}),
	);
};
/** The colour of this place on the legend. */
const onLegend = (stops: { rgb: Rgb; at: number }[], share: number): Rgb => {
	const to = Math.max(
		1,
		stops.findIndex(({ at }) => at >= share),
	);
	const [a, b] = [stops[to - 1], stops[to]];
	const part = (share - a.at) / (b.at - a.at);
	return a.rgb.map((from, c) => from + (b.rgb[c] - from) * part) as Rgb;
};
const isNear = (a: Rgb, b: Rgb, by = 2) =>
	a.every((value, c) => Math.abs(value - b[c]) <= by);

for (const theme of ["dark", "light"] as const) {
	test(`each base has the colour that the legend has for its value, and a letter that can be read, in the ${theme} theme`, async ({
		page,
	}) => {
		await opens(page, `RNA-001&theme=${theme}`);
		await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
		const { sequence } = RECORDS["RNA-001"];
		const [shape, signed] = tracksOf(RECORDS["RNA-001"]);
		for (const { name, values, least, most } of [shape, signed]) {
			await page.getByRole("button", { name: /^Colour by/ }).click();
			await page.getByRole("menuitemradio", { name, exact: true }).click();
			await expect(
				page.getByRole("button", { name: `Colour by ${name}`, exact: true }),
			).toBeVisible();
			const stops = await legendOf(page);
			expect(stops.length).toBeGreaterThan(5);
			expect([stops[0].at, stops.at(-1)?.at]).toEqual([0, 1]);
			const bases = await paintedOf(page);
			const wrong = bases.flatMap((one, i) => {
				const value = values[i];
				const { rgb } = parseColour(one.fill);
				const says: string[] = [];
				if (one.dotted !== (value === null)) says.push("dotted");
				if (value !== null) {
					const share = (value - least) / (most - least);
					if (!isNear(rgb, onLegend(stops, share)))
						says.push(`${one.fill} for ${value}`);
				}
				if (one.letter !== sequence[i]) says.push(`letter ${one.letter}`);
				if (contrast(parseColour(one.ink).rgb, rgb) < 4.5)
					says.push(`ink ${one.ink} on ${one.fill}`);
				if (
					Math.hypot(one.letterAt.x - one.at.x, one.letterAt.y - one.at.y) > 2.5
				)
					says.push("letter beside its base");
				return says.map((what) => `${sequence[i]}${i + 1}: ${what}`);
			});
			expect(wrong).toEqual([]);
			expect(bases).toHaveLength(sequence.length);
		}
		// Low to high is one way, so that it is read without the legend too.
		await page.getByRole("button", { name: /^Colour by/ }).click();
		await page
			.getByRole("menuitemradio", { name: shape.name, exact: true })
			.click();
		const light = (await legendOf(page)).map(({ rgb }) => luminance(rgb));
		const sorted = [...light].sort((a, b) => a - b);
		expect(light).toEqual(theme === "dark" ? sorted : sorted.reverse());
	});
}

test("the colours are those of the theme, also when it changes while the drawing is open", async ({
	page,
}) => {
	await opens(page, "RNA-001&theme=light");
	const light = await paintedOf(page);
	await page.evaluate(() =>
		document.documentElement.setAttribute("data-theme", "dark"),
	);
	await expect
		.poll(async () => (await paintedOf(page))[0].fill)
		.not.toBe(light[0].fill);
	const now = await paintedOf(page);
	const stops = await legendOf(page);
	await opens(page, "RNA-001&theme=dark");
	expect(now.map(({ fill, ink }) => [fill, ink])).toEqual(
		(await paintedOf(page)).map(({ fill, ink }) => [fill, ink]),
	);
	expect(stops).toEqual(await legendOf(page));
});

test("the outline of what is selected goes round those bases, and the cursor round its own", async ({
	page,
}) => {
	await opens(page, "RNA-001");
	/** The bases whose middle a slot's widest line covers. */
	const coveredBy = (slot: string) =>
		drawing(page).evaluate((at, slot) => {
			const paths = [...at.querySelectorAll<SVGPathElement>(`${slot} path`)];
			return [...at.querySelectorAll<SVGCircleElement>("circle[data-position]")]
				.filter((one) => {
					const box = one.getBoundingClientRect();
					const middle = new DOMPoint(
						box.left + box.width / 2,
						box.top + box.height / 2,
					);
					return paths.some((path) =>
						path.isPointInStroke(
							middle.matrixTransform(path.getScreenCTM()?.inverse()),
						),
					);
				})
				.map((one) => Number(one.dataset.position));
		}, slot);
	await base(page, 3).dblclick();
	await expect
		.poll(() => coveredBy("[data-slot=drawing-selection]"))
		.toEqual([1, 2, 3, 4, 5, 6, 7, 66, 67, 68, 69, 70, 71, 72]);
	await base(page, 20).click();
	await base(page, 23).click({ modifiers: ["Shift"] });
	await base(page, 45).click({ modifiers: [MOD] });
	await expect
		.poll(() => coveredBy("[data-slot=drawing-selection]"))
		.toEqual([20, 21, 22, 23, 45]);
	await drawing(page).focus();
	for (const [key, position] of [
		["ArrowRight", 46],
		["Home", 1],
		["ArrowUp", 72],
	] as const) {
		await page.keyboard.press(key);
		const mark = await page
			.locator("[data-slot=drawing-cursor]")
			.evaluate((at) => {
				const { left, top, width, height } = at.getBoundingClientRect();
				return { x: left + width / 2, y: top + height / 2, width };
			});
		const { at } = (await paintedOf(page))[position - 1];
		expect(Math.hypot(mark.x - at.x, mark.y - at.y)).toBeLessThan(1.5);
		expect(mark.width).toBeGreaterThan(at.width);
	}
});

for (const name of ["pseudoknot", "kissing"] as const)
	test(`${name}: each pair that crosses has a line from the one base to the other, and it lights up`, async ({
		page,
	}) => {
		await opens(page, name);
		const { crossing } = elementsOf(RECORDS[name]);
		expect(crossing.length).toBeGreaterThan(3);
		const ends = await drawing(page).evaluate((at) => {
			const bases = [
				...at.querySelectorAll<SVGCircleElement>("circle[data-position]"),
			];
			const baseAt = (x: number, y: number) =>
				bases.findIndex(
					(one) =>
						Math.hypot(one.cx.baseVal.value - x, one.cy.baseVal.value - y) <
						0.01,
				) + 1;
			const paths = at.querySelectorAll<SVGPathElement>(
				"[data-slot=crossing-pairs] path",
			);
			return [...paths]
				.flatMap((path) => (path.getAttribute("d") ?? "").split(/(?=M)/))
				.map((line) => {
					const numbers = (line.match(/-?[\d.]+(?:e-?\d+)?/g) ?? []).map(
						Number,
					);
					return [
						baseAt(numbers[0], numbers[1]),
						baseAt(numbers.at(-2) ?? 0, numbers.at(-1) ?? 0),
					].sort((a, b) => a - b);
				})
				.sort((a, b) => a[0] - b[0]);
		});
		expect(ends).toEqual(
			crossing.map((pair) => [...pair]).sort((a, b) => a[0] - b[0]),
		);
		// The line of the base under the pointer, from edge to edge.
		const [i, j] = crossing[1];
		const lit = page.locator("[data-slot=line-of-pair]");
		await expect(lit).toHaveCount(0);
		await base(page, i).hover();
		await expect(lit).toHaveCount(1);
		const [from, to] = await lit.evaluate((at) => {
			const path = at as SVGPathElement;
			return [0, path.getTotalLength()].map((length) => {
				const point = path
					.getPointAtLength(length)
					.matrixTransform(path.getScreenCTM() ?? undefined);
				return { x: point.x, y: point.y };
			});
		});
		const bases = await paintedOf(page);
		const away = (point: typeof from, position: number) => {
			const { at } = bases[position - 1];
			return Math.hypot(point.x - at.x, point.y - at.y) - at.width / 2;
		};
		const gaps = [away(from, i) + away(to, j), away(from, j) + away(to, i)];
		expect(Math.min(...gaps)).toBeLessThan(8);
	});

test("letters that a file can hold and values that are none are shown as they are", async ({
	page,
}) => {
	await opens(page, "odd");
	expect((await paintedOf(page)).map(({ letter }) => letter).join("")).toBe(
		RECORDS.odd.sequence,
	);
	// G and A are no standard pair; T is a U, and R may be the right one.
	const marks = drawing(page).locator("[data-pair]");
	await expect(marks).toHaveCount(1);
	await expect(marks).toHaveAttribute("data-pair", "non-canonical");
	const says = async (position: number, what: string) => {
		await base(page, position).hover();
		await expect(readout(page)).toHaveText(what);
	};
	await says(3, "T3 · paired with A12 · Stem 1 · Odd values not measured");
	await says(
		5,
		"G5 · paired with A10 (non-canonical) · Stem 1 · Odd values not measured",
	);
	await says(4, "a4 · paired with U11 · Stem 1 · Odd values not measured");
	// Next to nothing is not nothing, and what lies beyond an end is said as it is.
	await says(1, "G1 · paired with C14 · Stem 1 · Odd values 0");
	await says(2, "G2 · paired with R13 · Stem 1 · Odd values 0.0004");
	await says(6, "G6 · unpaired · Hairpin loop 1 · Odd values −0.5");
	await says(7, "A7 · unpaired · Hairpin loop 1 · Odd values 1.5");
	await expect(page.locator("[data-slot=legend]")).toHaveText("≤ 0≥ 1");
	const bases = await paintedOf(page);
	expect(bases.flatMap(({ dotted }, i) => (dotted ? [i + 1] : []))).toEqual([
		3, 4, 5, 10, 11, 12, 13, 14,
	]);
	expect(bases[5].fill).toBe(bases[0].fill);
	expect(bases[6].fill).toBe(bases[8].fill);
	// A letter is asked for as the readout writes it.
	const goes = async (text: string) => {
		await page.getByRole("button", { name: "Go to…" }).click();
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	};
	await goes("R13");
	await expect(readout(page)).toContainText("R13 · paired with G2");
	await goes("A4");
	await expect(readout(page)).toContainText("a4 · paired with U11");
	await goes("S1");
	await expect(selection(page)).toHaveText(
		"Stem 1 of ODD-1: 1–5 and 10–14, 5 pairs",
	);
});

test("another record starts afresh, another state of the same one keeps the bases, and one without a sequence says so", async ({
	page,
}) => {
	const errors: Error[] = [];
	page.on("pageerror", (error) => errors.push(error));
	await opens(page, "large");
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type("stem 20");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toContainText("Stem 20 of lncRNA-7");
	await becomes(page, "hairpin");
	await expect(readout(page)).toHaveText("");
	await expect(selection(page)).toHaveText("");
	await expect(page.locator("[data-slot=drawing-selection]")).toHaveCount(0);
	expect(await paintedOf(page)).toHaveLength(10);
	await becomes(page, "empty");
	await expect(page.getByRole("heading", { name: "Nothing" })).toBeVisible();
	await expect(page.getByText("This record has no sequence.")).toBeVisible();
	await expect(drawing(page)).toHaveCount(0);
	await becomes(page, "RNA-001");
	await base(page, 3).dblclick();
	await expect(selection(page)).toContainText("Stem 1 of RNA-001");
	const before = (await paintedOf(page))[2].at;
	// Where another part of it was looked at closely, the other drawing is seen as a whole.
	for (let i = 0; i < 3; i++) await tool(page, "Zoom in").click();
	await page.waitForTimeout(400);
	await drawing(page).getByText("Stem 1", { exact: true }).hover();
	// What is selected already is not told a second time.
	await expect(page.locator("[data-slot=drawing-outline]")).not.toHaveCount(0);
	await expect(readout(page)).toHaveText("");
	await becomes(page, "RNA-001-open");
	// The pointer is on it still, which is told of nothing that is not there.
	await expect(readout(page)).not.toContainText("Stem 1");
	const box = await drawing(page).boundingBox();
	if (!box) throw new Error("no drawing");
	const outside = (await paintedOf(page)).filter(
		({ at: { x, y } }) =>
			x < box.x || y < box.y || x > box.x + box.width || y > box.y + box.height,
	);
	expect(outside).toEqual([]);
	// The same bases are selected, by what they are now: this stem is open here.
	await expect(selection(page)).toHaveText("14 nt of RNA-001: 1–7 and 66–72");
	await expect(page.locator("[data-slot=drawing-selection]")).toHaveCount(1);
	await expect(readout(page)).toHaveText("");
	expect((await paintedOf(page))[2].at).not.toEqual(before);
	await drawing(page).focus();
	await page.keyboard.press("Escape");
	await expect(readout(page)).toContainText("G3 · unpaired");
	await becomes(page, "RNA-001");
	await drawing(page).focus();
	await page.keyboard.press(
		process.platform === "darwin" ? "Meta+z" : "Control+z",
	);
	await expect(selection(page)).toContainText("Stem 1 of RNA-001");
	await becomes(page, "one");
	await expect(readout(page)).toHaveText("");
	await expect(base(page, 1)).toBeVisible();
	expect(errors).toEqual([]);
});

test("values that come later colour the bases, and a change of the values leaves the selection", async ({
	page,
}) => {
	await opens(page, "RNA-001&tracks=none");
	await expect(page.getByRole("button", { name: /^Colour by/ })).toHaveCount(0);
	const fills = async () =>
		new Set((await paintedOf(page)).map(({ fill }) => fill)).size;
	expect(await fills()).toBe(1);
	await base(page, 3).dblclick();
	await becomes(page, "RNA-001");
	await expect(
		page.getByRole("button", { name: "Colour by SHAPE" }),
	).toBeVisible();
	expect(await fills()).toBeGreaterThan(5);
	await expect(selection(page)).toContainText("Stem 1 of RNA-001");
	await expect(page.locator("[data-slot=mean]")).toHaveText("mean SHAPE 0.103");
	// Whoever wants no colour keeps none.
	await page.getByRole("button", { name: /^Colour by/ }).click();
	await page.getByRole("menuitemradio", { name: "No colour" }).click();
	await becomes(page, "RNA-001&tracks=none");
	await becomes(page, "RNA-001");
	await expect(
		page.getByRole("button", { name: "Colour by No colour" }),
	).toBeVisible();
	expect(await fills()).toBe(1);
});

test.describe("the pointer", () => {
	test.beforeEach(({ page }) => opens(page, "RNA-001"));

	/** A place beside a base, away from the others. */
	const beside = async (page: Page, position: number, pixels: number) => {
		const bases = await paintedOf(page);
		const { at } = bases[position - 1];
		const middle = {
			x: bases.reduce((sum, one) => sum + one.at.x, 0) / bases.length,
			y: bases.reduce((sum, one) => sum + one.at.y, 0) / bases.length,
		};
		const far = Math.hypot(at.x - middle.x, at.y - middle.y);
		return {
			x: at.x + ((at.x - middle.x) * pixels) / far,
			y: at.y + ((at.y - middle.y) * pixels) / far,
		};
	};

	test("takes a base from 11 pixels away and not from 14, also where it is drawn small", async ({
		page,
	}) => {
		for (let i = 0; i < 3; i++) await tool(page, "Zoom out").click();
		const { width } = (await paintedOf(page))[21].at;
		expect(width / 2).toBeLessThan(11);
		const [far, near] = [
			await beside(page, 22, 14),
			await beside(page, 22, 11),
		];
		await page.mouse.click(far.x, far.y);
		await expect(selection(page)).toHaveText("");
		await page.mouse.click(near.x, near.y);
		await expect(selection(page)).toHaveText(/^[ACGU]2\d of RNA-001$/);
	});

	test("clicks where it moves by 3 pixels, drags where it moves by 6, and a drag that the system ends is over", async ({
		page,
	}) => {
		const [{ at }] = (await paintedOf(page)).slice(44);
		const drags = async (by: number) => {
			await page.mouse.move(at.x, at.y);
			await page.mouse.down();
			await page.mouse.move(at.x + by, at.y);
		};
		await drags(3);
		await page.mouse.up();
		await expect(selection(page)).toHaveText("C45 of RNA-001");
		expect((await paintedOf(page))[44].at.x).toBeCloseTo(at.x, 0);
		await page.keyboard.press("Escape");
		await drags(6);
		await page.mouse.up();
		expect((await paintedOf(page))[44].at.x).toBeCloseTo(at.x + 6, 0);
		await expect(selection(page)).not.toContainText("45");
		await tool(page, "Fit").click();
		await drags(40);
		await drawing(page).dispatchEvent("pointercancel", { pointerId: 1 });
		await page.mouse.move(at.x + 200, at.y + 90);
		expect((await paintedOf(page))[44].at.x).toBeCloseTo(at.x + 40, 0);
		await page.mouse.up();
		await expect(selection(page)).not.toContainText("45");
	});

	test("between two parts that share a pair it means the smaller one", async ({
		page,
	}) => {
		const bases = await paintedOf(page);
		const [a, b] = [bases[6].at, bases[65].at];
		await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2);
		await expect(page.locator("[data-slot=drawing-outline]")).toHaveAttribute(
			"data-name",
			"Stem 1",
		);
	});

	test("a pinch makes it larger round the fingers, in WebKit's words and in the others'", async ({
		page,
	}) => {
		const [{ at }] = (await paintedOf(page)).slice(44);
		const pinches = (type: string, scale: number) =>
			drawing(page).evaluate(
				(svg, { type, scale, x, y }) => {
					const event = new Event(type, { bubbles: true, cancelable: true });
					Object.assign(event, { scale, clientX: x, clientY: y });
					svg.dispatchEvent(event);
					return event.defaultPrevented;
				},
				{ type, scale, x: at.x, y: at.y },
			);
		// The scale is that of the whole pinch, and not of a step.
		for (const [type, scale] of [
			["gesturestart", 1],
			["gesturechange", 1.5],
			["gesturechange", 2],
		] as const)
			expect(await pinches(type, scale)).toBe(true);
		const now = (await paintedOf(page))[44].at;
		expect((now.width - 1) / (at.width - 1)).toBeCloseTo(2, 1);
		expect(Math.hypot(now.x - at.x, now.y - at.y)).toBeLessThan(1.5);
		// A second one begins at 1 again.
		await pinches("gesturestart", 1);
		await pinches("gesturechange", 0.5);
		await expect
			.poll(async () => (await paintedOf(page))[44].at.width)
			.toBeCloseTo(at.width, 0);
		await page.mouse.move(Math.round(at.x), Math.round(at.y));
		await page.keyboard.down("Control");
		await page.mouse.wheel(0, -5);
		await page.keyboard.up("Control");
		await expect
			.poll(async () => (await paintedOf(page))[44].at.width)
			.toBeGreaterThan(at.width + 0.5);
	});
});

test("the drawing fits its pane again when that changes, unless the person has moved it", async ({
	page,
}) => {
	await opens(page, "RNA-001");
	const width = async () => (await paintedOf(page))[0].at.width;
	const wide = await width();
	await page.setViewportSize({ width: 420, height: 592 });
	await expect.poll(width).toBeLessThan(wide * 0.75);
	await page.setViewportSize({ width: 1000, height: 932 });
	await expect.poll(width).toBeCloseTo(wide, 1);
	await tool(page, "Zoom in").click();
	const own = await width();
	await page.setViewportSize({ width: 700, height: 672 });
	await expect(page.locator("[data-slot=legend]")).toBeVisible();
	expect(await width()).toBeCloseTo(own, 1);
});

test("Go to shows all of a range, however far in the person was", async ({
	page,
}) => {
	await opens(page, "large");
	const goes = async (text: string) => {
		await page.getByRole("button", { name: "Go to…" }).click();
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	};
	const outside = async (from: number, to: number) => {
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("no pane");
		return (await paintedOf(page))
			.slice(from - 1, to)
			.filter(
				({ at }) =>
					at.x < pane.x ||
					at.x > pane.x + pane.width ||
					at.y < pane.y ||
					at.y > pane.y + pane.height,
			).length;
	};
	await goes("900");
	expect(await outside(200, 600)).toBeGreaterThan(200);
	await goes("200..600");
	await expect(selection(page)).toHaveText("401 nt of lncRNA-7 (200–600)");
	expect(await outside(200, 600)).toBe(0);
	await goes("3'");
	await expect(readout(page)).toContainText(" · 3′ end · ");
	expect(await outside(1190, 1190)).toBe(0);
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type("the end");
	await page.keyboard.press("Enter");
	await expect(page.getByRole("status")).toHaveText(
		"Nothing here has that name. It takes a position, a range such as 10–20, or a name such as 5′ end",
	);
});

test("a long name of a track is cut in a small window, and neither its scale nor the buttons beside it", async ({
	page,
}) => {
	const colour = page.getByRole("button", { name: /^Colour by/ });
	for (const [record, width] of [
		["RNA-001&model", 320],
		["RNA-001&model", 360],
		["RNA-001", 320],
		["RNA-001&model", 700],
	] as const) {
		await page.setViewportSize({ width, height: 732 });
		await opens(page, record);
		await colour.click();
		await page
			.getByRole("menuitemradio", { name: "SHAPE minus prediction" })
			.click();
		const at = `${record} at ${width}`;
		await expect(colour, at).toHaveAttribute("title", "SHAPE minus prediction");
		const box = await colour.boundingBox();
		if (!box) throw new Error("no button");
		expect(box.x, at).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width, at).toBeLessThanOrEqual(width);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth),
			at,
		).toBeLessThanOrEqual(width);
		expect(
			await colour
				.locator("[data-slot=legend]")
				.evaluate((one) => one.scrollWidth <= one.clientWidth),
			at,
		).toBe(true);
		for (const name of await page
			.getByRole("group", { name: "Views" })
			.getByRole("button")
			.all())
			await expect(name, at).toBeInViewport({ ratio: 1 });
	}
});
