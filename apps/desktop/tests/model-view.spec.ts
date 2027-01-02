// The 3D model of a record beside its drawing, by hand on the development page (docs/design/workspace-interaction.md, section 13).
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	firstTurn,
	fitted,
	onPane,
	radiusOf,
} from "../src/viewers/model/camera";
import { complexOf, modelOf } from "../src/viewers/model/dev/made";
import { mean, residuesOf, type Vec } from "../src/viewers/model/model";
import { middleOf, stacksOf } from "../src/viewers/model/shape";
import { RECORDS } from "../src/viewers/structure/dev/records";
import { DEV } from "./components-page";

test.use({ baseURL: DEV, viewport: { width: 1200, height: 812 } });
// GitHub's machine has no graphics card: there each picture of the model takes its processor a good part of a second.
test.describe.configure({ timeout: process.env.CI ? 180_000 : 30_000 });
const MOD = process.platform === "darwin" ? "Meta" : "Control";

const model = (page: Page) =>
	page.getByRole("application", { name: /3D model$/ });
const table = (page: Page) => page.getByRole("grid", { name: /^Residues of/ });
const drawing = (page: Page) =>
	page.getByRole("application", { name: /secondary structure$/ });
const readout = (page: Page) => page.locator("[data-slot=readout]");
const selection = (page: Page) => page.locator("[data-slot=selection]");
const said = (page: Page) => page.locator("[aria-live=polite].sr-only");
const inModel = (page: Page) => page.locator("section[aria-label='3D model']");
const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
const label = (page: Page, text: string | RegExp) =>
	inModel(page).locator("text", { hasText: text });

async function opens(page: Page, kind = "") {
	await page.goto(`/?structure=RNA-001&model${kind && `=${kind}`}`);
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await expect(inModel(page).locator("[data-label]").first()).toBeVisible();
}
async function shows(page: Page, from: string, to: string) {
	await button(page, `Shown as: ${from}`).click();
	await page.getByRole("menuitemradio", { name: to }).click();
	await expect(button(page, `Shown as: ${to}`)).toBeVisible();
	await expect(page.getByRole("menu")).toHaveCount(0);
}
/** Where a residue is while nothing has been turned: the same as the view works out. */
async function placeOf(page: Page, residue: number, kind = "") {
	const { model: whole } = (kind ? complexOf : modelOf)(RECORDS["RNA-001"]);
	const residues = residuesOf(whole);
	const points = residues.flatMap(({ atoms }) =>
		atoms.map(({ x, y, z }): Vec => [x, y, z]),
	);
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	const radius = radiusOf(points, mean(points));
	const turn = firstTurn(points, stacksOf(residues));
	const camera = fitted(points, turn, box, radius);
	const { x, y } = onPane(camera, box, radius, middleOf(residues[residue]));
	return { x: box.x + x, y: box.y + y };
}
/** What the canvas shows, in small: enough to tell whether it has changed. */
const picture = (page: Page) =>
	model(page)
		.locator("canvas")
		.evaluate((at: HTMLCanvasElement) => {
			const small = document.createElement("canvas");
			[small.width, small.height] = [48, 48];
			const on = small.getContext("2d");
			on?.drawImage(at, 0, 0, 48, 48);
			return [...(on?.getImageData(0, 0, 48, 48).data ?? [])];
		});
const differs = (a: readonly number[], b: readonly number[]) =>
	a.reduce((sum, one, i) => sum + Math.abs(one - b[i]), 0) / a.length;
/** Where it stands once it has come to rest: the names are laid out again a moment after the selection has changed. */
async function atRest(it: Locator) {
	let last: Awaited<ReturnType<Locator["boundingBox"]>> = null;
	await expect
		.poll(
			async () => {
				const now = await it.boundingBox();
				const rests = now !== null && now.x === last?.x && now.y === last.y;
				last = now;
				return rests;
			},
			{ intervals: [150] },
		)
		.toBe(true);
	if (!last) throw new Error("it is not to be seen");
	return last as { x: number; y: number };
}
/** Once it stands still. */
async function still(page: Page) {
	let last = await picture(page);
	await expect
		.poll(async () => {
			const now = await picture(page);
			const away = differs(last, now);
			last = now;
			return away;
		})
		.toBe(0);
	return last;
}

test("the drawing and the model have one selection", async ({ page }) => {
	await opens(page);
	const before = await still(page);
	await drawing(page).getByText("Stem 2", { exact: true }).click();
	await expect(selection(page)).toContainText("Stem 2 of RNA-001: ");
	await expect(label(page, "G10")).toBeVisible();
	await expect
		.poll(async () => differs(before, await picture(page)))
		.toBeGreaterThan(0.05);
	// And the other way round: a base that stands out of a loop.
	const at = await placeOf(page, 19);
	await page.mouse.move(at.x, at.y);
	await expect(readout(page)).toContainText("20 · Hairpin loop 1");
	// What the pointer is on in one view is marked in the other.
	const outline = page.locator("[data-slot=drawing-outline]");
	await expect(outline).toHaveAttribute("data-name", "Hairpin loop 1");
	const ring = page.locator("[data-slot=pointed]");
	await expect(ring).toHaveCount(1);
	await expect(drawing(page).locator("[data-slot=pointed]")).toHaveCount(1);
	const base = await drawing(page)
		.locator("text", { hasText: /^20$/ })
		.boundingBox();
	await page.mouse.move((base?.x ?? 0) + (base?.width ?? 0) + 22, base?.y ?? 0);
	await expect(inModel(page).locator("[data-slot=pointed]")).toHaveCount(1);
	await expect(drawing(page).locator("[data-slot=pointed]")).toHaveCount(1);
	await page.mouse.click(at.x, at.y);
	await expect(selection(page)).toHaveText("A20 of RNA-001");
	await expect(page.locator("[data-slot=drawing-selection]")).toHaveCount(1);
	const next = await placeOf(page, 17);
	await page.keyboard.down("Shift");
	await page.mouse.click(next.x, next.y);
	await page.keyboard.up("Shift");
	await expect(selection(page)).toHaveText("3 nt of RNA-001 (18–20)");
	await page.keyboard.down(MOD);
	await page.mouse.click(at.x, at.y);
	await page.keyboard.up(MOD);
	await expect(selection(page)).toHaveText("2 nt of RNA-001 (18–19)");
	await page.mouse.dblclick(at.x, at.y);
	await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001: ");
});

test("dragging turns it, with Shift or the right button it is moved, and nothing is selected", async ({
	page,
}) => {
	await opens(page);
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	const [x, y] = [
		Math.round(box.x + box.width / 2),
		Math.round(box.y + box.height / 2),
	];
	const drags = async (right: number, options?: { button: "right" }) => {
		await page.mouse.move(x, y);
		await page.mouse.down(options);
		await page.mouse.move(x + right, y + 30, { steps: 4 });
		await page.mouse.up(options);
		return still(page);
	};
	const end = label(page, "5′");
	/** Its word can go to the other side of it, but not the line that leads there. */
	const placeOfEnd = () =>
		end.evaluate((word) => {
			const line = document.querySelector<SVGPathElement>(
				'path[data-line="5′"]',
			);
			const { x, y, width, height } = word.getBoundingClientRect();
			if (!line) return { x: x + width / 2, y: y + height / 2 };
			const at = line
				.getPointAtLength(0)
				.matrixTransform(line.getScreenCTM() ?? undefined);
			return { x: at.x, y: at.y };
		});
	const first = await still(page);
	const turned = await drags(90);
	expect(differs(first, turned)).toBeGreaterThan(0.5);
	const [a] = [await placeOfEnd()];
	await page.keyboard.down("Shift");
	await drags(90);
	await page.keyboard.up("Shift");
	const b = await placeOfEnd();
	expect(b.x - a.x).toBeGreaterThan(50);
	expect(b.y - a.y).toBeGreaterThan(10);
	await drags(-90, { button: "right" });
	const c = await placeOfEnd();
	expect(c.x - b.x).toBeLessThan(-50);
	await expect(selection(page)).toHaveText("");
	// All of it again, as it is turned now; and once more, as at first.
	const fit = button(page, "Fit").last();
	await fit.click();
	await expect(said(page)).toHaveText("All of it is in view");
	expect(differs(turned, await still(page))).toBeLessThan(9);
	expect(differs(first, await still(page))).toBeGreaterThan(0.5);
	await fit.click();
	await expect(said(page)).toHaveText("All of it is in view, as at first");
	await expect.poll(async () => differs(first, await still(page))).toBe(0);
});

test("with the keyboard: the same keys as in the drawing, and those that turn it", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	await expect(readout(page)).toContainText("A1 · paired with U72");
	const cursor = inModel(page).locator("[data-slot=drawing-cursor]");
	await expect(cursor).toHaveCount(1);
	await page.keyboard.press("s");
	await expect(selection(page)).toContainText("Stem 1 of RNA-001: ");
	await page.keyboard.press("n");
	await page.keyboard.press("Space");
	await expect(selection(page)).toContainText("nt of RNA-001: ");
	const before = await still(page);
	await page.keyboard.press("Alt+ArrowLeft");
	expect(differs(before, await still(page))).toBeGreaterThan(0.2);
	await page.keyboard.press("Alt+ArrowRight");
	expect(differs(before, await still(page))).toBeLessThan(0.05);
	await page.keyboard.press("+");
	await expect(said(page)).toHaveText("125 % of its size in full view");
	await page.keyboard.press("0");
	await expect(said(page)).toHaveText("All of it is in view");
	await page.keyboard.press("0");
	await expect(said(page)).toHaveText("All of it is in view, as at first");
	await page.keyboard.press("Alt+ArrowUp");
	await expect(said(page)).toHaveText("Turned 15° up");
	await page.keyboard.press("0");
	await still(page);
	// Whoever asks for what is selected wants to see it well: it comes closer at once.
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText("Closer to the selection");
	const whole = await still(page);
	expect(differs(before, whole)).toBeGreaterThan(0.5);
	await page.keyboard.press(`${MOD}+a`);
	await page.keyboard.press("0");
	await still(page);
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText("The selection is in view");
	await page.keyboard.press("?");
	const keys = page.getByRole("dialog", { name: "Keys" });
	await expect(keys).toContainText("Go to selection; again: the next copy");
	await page.keyboard.press("Escape");
	// Back to where the person was, and not to the drawing.
	await expect(model(page)).toBeFocused();
	await page.keyboard.press("g");
	await page.keyboard.type("Hairpin loop 2");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toContainText("Hairpin loop 2 of RNA-001");
	await expect(model(page)).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(selection(page)).toHaveText("");
});

test("a selection that cannot be seen is said to be so, and one press leads to it", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("44-45");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toHaveText("2 nt of RNA-001 (44–45)");
	const goes = page.getByRole("button", {
		name: "Go to selection",
		exact: true,
	});
	// All of it is in view, and can be seen closer.
	expect(await where(page)).toBe("seen");
	for (let i = 0; i < 9; i++) await page.keyboard.press("+");
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	await page.keyboard.down("Shift");
	for (let i = 0; i < 2; i++) {
		await page.mouse.move(box.x + 20, box.y + 20);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width - 20, box.y + box.height - 60, {
			steps: 5,
		});
		await page.mouse.up();
	}
	await page.keyboard.up("Shift");
	await expect.poll(() => where(page)).toBe("outside");
	await goes.focus();
	await page.keyboard.press("Enter");
	await expect(goes).toHaveCount(0);
	// The button is gone, and the person is in the view.
	await expect(model(page)).toBeFocused();
	await expect(label(page, "44")).toBeVisible();
});

test("every view goes to what is selected, whichever of them is asked", async ({
	page,
}) => {
	await opens(page);
	await drawing(page).getByText("Hairpin loop 2", { exact: true }).click();
	const before = await still(page);
	const goes = page.getByRole("button", {
		name: "Go to selection",
		exact: true,
	});
	/** Turned away from the loop, close up. */
	const leaves = async () => {
		await model(page).focus();
		for (let i = 0; i < 8; i++) await page.keyboard.press("Alt+ArrowLeft");
		const away = await still(page);
		expect(differs(before, away)).toBeGreaterThan(0.3);
		return away;
	};
	const away = await leaves();
	await drawing(page).focus();
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText(/^What is selected is in view/);
	expect(differs(away, await still(page))).toBeGreaterThan(0.3);
	await expect(goes).toHaveCount(0);
	// The menu, which names this key, does the same.
	const again = await leaves();
	await button(page, "More for the selection").click();
	await page.getByRole("menuitem", { name: /^Go to selection/ }).click();
	expect(differs(again, await still(page))).toBeGreaterThan(0.3);
	await expect(goes).toHaveCount(0);
	// With nothing selected they go to the base that the person is on.
	await drawing(page).focus();
	await page.keyboard.press("Escape");
	const alone = await leaves();
	await drawing(page).focus();
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText(/^[ACGU]\d+ is in view/);
	expect(differs(alone, await still(page))).toBeGreaterThan(0.3);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toContainText("Hairpin loop 2 of ");
	// And the drawing goes with the model.
	const pane = await drawing(page).boundingBox();
	const isIn = async () => {
		const cursor = drawing(page).locator("[data-slot=drawing-cursor]");
		if ((await cursor.count()) === 0) return false;
		const box = await cursor.boundingBox();
		return (
			!!box &&
			!!pane &&
			box.x > pane.x &&
			box.y > pane.y &&
			box.x + box.width < pane.x + pane.width &&
			box.y + box.height < pane.y + pane.height
		);
	};
	await drawing(page).focus();
	await page.keyboard.press("t");
	await expect.poll(isIn).toBe(true);
	for (let i = 0; i < 8; i++) await page.keyboard.press("+");
	for (let i = 0; i < 12; i++) await page.keyboard.press("Alt+ArrowLeft");
	await expect.poll(isIn).toBe(false);
	await model(page).focus();
	await page.keyboard.press("t");
	await expect(said(page)).toContainText(/selection/);
	await expect.poll(isIn).toBe(true);
});

test("what a file has besides the record is seen, named, and selected beside it", async ({
	page,
}) => {
	await opens(page, "complex");
	const residues = residuesOf(complexOf(RECORDS["RNA-001"]).model);
	const ion = residues.findIndex(({ name }) => name === "MG");
	const at = await placeOf(page, ion, "complex");
	await page.mouse.move(at.x, at.y);
	await expect(readout(page)).toHaveText(
		"MG 202 in chain L · not part of RNA-001 · 18.6 Å from A24 in chain A",
	);
	await page.mouse.click(at.x, at.y);
	await expect(readout(page)).toHaveText(
		"MG 202 in chain L · nothing of RNA-001 within 4 Å: the nearest is A24 in chain A, 18.6 Å away",
	);
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	// The RNA is there twice: both have the labels and the cursor, and what one of them lacks is said.
	await drawing(page).getByText("Hairpin loop 1", { exact: true }).click();
	await expect(label(page, "A16")).toHaveCount(2);
	await expect(page.locator("[data-slot=note]")).toHaveText(
		"Not in chain A: 17–19 (would be 117–119)",
	);
	await model(page).focus();
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowLeft");
	await expect(inModel(page).locator("[data-slot=drawing-cursor]")).toHaveCount(
		2,
	);
});

test("as sticks, every atom is there, and the selection stays", async ({
	page,
}) => {
	await opens(page);
	await drawing(page).getByText("Stem 3", { exact: true }).click();
	const ribbon = await still(page);
	await shows(page, "Ribbon", "Sticks");
	await expect(said(page)).toHaveText("Shown as: Sticks");
	expect(differs(ribbon, await still(page))).toBeGreaterThan(0.3);
	await expect(selection(page)).toContainText("Stem 3 of RNA-001: ");
});

test("the table has a row for every residue, and the same selection and keys", async ({
	page,
}) => {
	await opens(page, "complex");
	await shows(page, "Ribbon", "Table");
	await expect(model(page)).toHaveCount(0);
	const rows = table(page);
	// 153 residues, the three that the first copy lacks, and the head.
	await expect(rows).toHaveAttribute("aria-rowcount", "157");
	const row = (position: number) =>
		rows.locator(`[role=row][data-position="${position}"]`);
	await expect(row(8).first()).toContainText("PSU (U)");
	// The base that each is paired with, and how far away it is.
	const heads = rows.getByRole("columnheader");
	const titles = [
		"Selected",
		"Chain",
		"Number",
		"Residue",
		"Position",
		"Partner",
	];
	await expect(heads).toHaveText([...titles, "SHAPE"]);
	await expect(row(8).first().getByRole("gridcell").nth(5)).toHaveText("");
	await expect(row(3).first().getByRole("gridcell").nth(5)).toHaveText(
		/^C70 · \d\.\d Å$/,
	);
	// Without a track there is nothing that would stand in its column.
	await button(page, "Colour by SHAPE").click();
	await page.getByRole("menuitemradio", { name: "No colour" }).click();
	await expect(heads).toHaveText(titles);
	await expect(row(3).first().getByRole("gridcell")).toHaveCount(6);
	await button(page, "Colour by No colour").click();
	await page.getByRole("menuitemradio", { name: "SHAPE", exact: true }).click();
	await row(3).first().click();
	await expect(selection(page)).toHaveText("G3 of RNA-001");
	await expect(row(3).first()).toHaveAttribute("aria-selected", "true");
	await row(5)
		.first()
		.click({ modifiers: ["Shift"] });
	await expect(selection(page)).toHaveText("3 nt of RNA-001 (3–5)");
	// Its box adds, and takes out.
	await row(8).first().locator("[data-box]").click();
	await expect(selection(page)).toHaveText("4 nt of RNA-001: 3–5 and 8");
	await expect(rows).toBeFocused();
	// Up and down go from row to row here, and the row is told and seen.
	await page.keyboard.press("ArrowDown");
	await expect(readout(page)).toContainText("9 · ");
	const active = await rows.getAttribute("aria-activedescendant");
	await expect(page.locator(`[id="${active}"]`)).toHaveAttribute(
		"data-position",
		"9",
	);
	await expect(page.locator(`[id="${active}"]`)).toHaveCSS(
		"outline-style",
		"solid",
	);
	await expect(rows).toHaveCSS("outline-style", "none");
	await page.keyboard.press("End");
	const last = await rows.getAttribute("aria-activedescendant");
	await expect(page.locator(`[id="${last}"]`)).toContainText("MG");
	const isIn = () =>
		page.locator(`[id="${last}"]`).evaluate((at) => {
			const box = at.getBoundingClientRect();
			const pane = at.closest("[role=grid]")?.getBoundingClientRect();
			return (
				!!pane && box.top >= pane.top + 27 && box.bottom <= pane.bottom + 1
			);
		});
	expect(await isIn()).toBe(true);
	// What is not the record can be selected as well, and then it is what is selected.
	const ion = rows.getByRole("row", { name: /MG/ });
	await expect(ion).toContainText("not in the record");
	await ion.click({ modifiers: ["ControlOrMeta"] });
	await expect(selection(page)).toHaveText(
		"MG 202 in chain L and 4 nt of RNA-001: 3–5 and 8",
	);
	await ion.click();
	await expect(readout(page)).toHaveText(
		"MG 202 in chain L · nothing of RNA-001 within 4 Å: the nearest is A24 in chain A, 18.6 Å away",
	);
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	await shows(page, "Table", "Ribbon");
	await expect(model(page)).toBeVisible();
});

test("in the table the keys reach every row, also what is not in the record and what the file lacks", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	await page.keyboard.press("Shift+Tab");
	await button(page, "Shown as: Ribbon").focus();
	await page.keyboard.press("Enter");
	await expect(
		page.getByRole("menuitemradio", { name: "Ribbon" }),
	).toBeFocused();
	await page.keyboard.press("End");
	await expect(
		page.getByRole("menuitemradio", { name: "Table" }),
	).toBeFocused();
	await page.keyboard.press("Enter");
	const rows = table(page);
	await expect(rows).toBeFocused();
	const row = async () => {
		const id = await rows.getAttribute("aria-activedescendant");
		return (await page.locator(`[id="${id}"]`).textContent())?.trim();
	};
	expect(await row()).toMatch(/^A101A1/);
	// Go to, and back to where the person was.
	await page.keyboard.press("g");
	await page.keyboard.type("a:116");
	await page.keyboard.press("Enter");
	await expect(rows).toBeFocused();
	expect(await row()).toMatch(/^✓A116A16/);
	await page.keyboard.press("ArrowDown");
	expect(await row()).toMatch(/^A117 .*missing in the fileU17/);
	await expect(said(page)).toContainText(" · not in chain A");
	await page.keyboard.press("Space");
	await expect(said(page)).toContainText("Not in chain A: 17");
	await page.keyboard.press("Escape");
	for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
	expect(await row()).toMatch(/^A120A20/);
	// Across the table is to the partner, and back.
	await page.keyboard.press("Home");
	await page.keyboard.press("ArrowRight");
	expect(await row()).toMatch(/^A172U72/);
	await page.keyboard.press("ArrowLeft");
	expect(await row()).toMatch(/^A101A1/);
	await page.keyboard.press("ArrowRight");
	// From one chain to the next.
	await page.keyboard.press("ArrowDown");
	expect(await row()).toMatch(/^B101A1/);
	await page.keyboard.press("PageDown");
	expect(await row()).toMatch(/^B111C11/);
	await page.keyboard.press("End");
	expect(await row()).toMatch(/^L202MG/);
	await expect(said(page)).toHaveText(
		"MG 202 in chain L · not part of RNA-001 · 18.6 Å from A24 in chain A",
	);
	await page.keyboard.press("ArrowDown");
	await expect(said(page)).toHaveText("This is the last row");
	await page.keyboard.press("Enter");
	await expect(said(page)).toHaveText(
		"MG 202 in chain L · nothing of RNA-001 within 4 Å: the nearest is A24 in chain A, 18.6 Å away",
	);
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowUp");
	expect(await row()).toMatch(/^P10ARG/);
	// Nothing that a key does in the other views is silent here.
	await page.keyboard.press("+");
	await expect(said(page)).toHaveText(
		"A table is not zoomed or turned: Ribbon and Sticks are",
	);
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText(/^MG 202 in chain L · /);
	expect(await row()).toMatch(/^✓?L202MG/);
	await page.keyboard.press("Escape");
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText("The row that you are on is in view");
	await page.keyboard.press("?");
	await expect(page.getByRole("dialog", { name: "Keys" })).toContainText(
		"Copy the selected bases as a table",
	);
	await page.keyboard.press("Escape");
	await expect(rows).toBeFocused();
	await page.keyboard.press("Home");
	await page.keyboard.press("s");
	await expect(said(page)).toContainText("Stem 1 of RNA-001");
	await page.keyboard.press("End");
	await page.keyboard.press("t");
	await expect(said(page)).toContainText(/ in chain [AB]/);
	await expect(
		rows.locator("[role=row][data-position='1']").first(),
	).toBeInViewport();
	await button(page, "Clear").focus();
	await page.keyboard.press("Enter");
	await expect(rows).toBeFocused();
});

test("a residue is found by its chain and number, and said to be the one that it is", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	};
	await goes("A:108");
	await expect(readout(page)).toHaveText(
		"U8 · Multiloop 1 · SHAPE 0.793 · PSU 108 (pseudouridine) in chain A",
	);
	await goes("118");
	const why = page.locator("form [role=status]");
	await expect(why).toHaveText(
		"Positions run from 1 to 72. Residue 118 of the file is B:118",
	);
	await page.keyboard.press("Escape");
	await goes("C:5");
	await expect(why).toHaveText(
		"The file has no chain C: it has chains A, B, P and L",
	);
	await page.keyboard.press("Escape");
	await goes("B:116-120, Stem 1");
	await expect(selection(page)).toHaveText(
		"19 nt of RNA-001: 1–7, 16–20 and 66–72",
	);
	// One residue under the pointer is one of one chain.
	const residues = residuesOf(complexOf(RECORDS["RNA-001"]).model);
	const second = residues.map(({ number }) => number).lastIndexOf("120");
	await page.keyboard.press("0");
	await still(page);
	await page.keyboard.press("0");
	await still(page);
	const at = await placeOf(page, second, "complex");
	await page.mouse.move(at.x, at.y);
	await expect(readout(page)).toHaveText(/^A20 · .* · 120 in chain B$/);
	await expect(model(page)).toHaveAccessibleDescription(
		/^Chains A and B are RNA-001\. Chain P: protein, 10 residues\. Also in the file: BNZ and MG\. Not in chain A: 17–19 \(would be 117–119\)\. All 21 pairs in chains A and B: base centres 4.3 Å apart · hydrogen bonds not checked\. /,
	);
	await expect(label(page, "Chain A 5′")).toHaveCount(1);
	await expect(label(page, "Chain P")).toHaveCount(1);
	await expect(label(page, "17–19 missing")).toHaveCount(1);
	await expect(inModel(page).locator("[data-slot=gap]")).toHaveCount(1);
	// An ion that is hidden is no copy that is hidden: the two are spoken of together still.
	await page.getByRole("button", { name: /^Parts/ }).click();
	await page.getByRole("menuitemcheckbox", { name: "MG" }).click();
	await page.keyboard.press("Escape");
	await expect(model(page)).toHaveAccessibleDescription(
		/ All 21 pairs in chains A and B: base centres 4.3 Å apart · hydrogen bonds not checked\. Hidden: MG\. /,
	);
});

test("close up the copy that was asked for is shown and named, and one press leads to the next", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
		await expect(model(page)).toBeFocused();
	};
	const next = inModel(page).getByRole("button", { name: /Go to chain/ });
	const chainOf = (chain: string) =>
		expect(readout(page)).toHaveText(`105–108 in chain ${chain}`);
	for (let i = 0; i < 12; i++) await page.keyboard.press("+");
	await goes("A:105-108");
	await chainOf("A");
	await goes("B:105-108");
	await chainOf("B");
	await still(page);
	await expect(next).toHaveText("Go to chain A");
	const before = await still(page);
	await next.click();
	await expect(said(page)).toHaveText("Turned to the selection in chain A");
	await chainOf("A");
	await expect(model(page)).toBeFocused();
	expect(differs(before, await still(page))).toBeGreaterThan(0.3);
	// With the key as with the button.
	await goes("B:105-108");
	await still(page);
	await expect(next).toHaveText("Go to chain A");
	await page.keyboard.press("t");
	await chainOf("A");
	// With both in the pane there is nothing to choose.
	await page.keyboard.press("0");
	await expect(next).toHaveCount(0);
	await goes("B:110");
	await expect(readout(page)).toContainText(" · 110 in chain B");
	// The person stays in this copy, whose base alone has the ring.
	const rings = inModel(page).locator("[data-slot=drawing-cursor]");
	await expect(rings).toHaveCount(1);
	await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toContainText(" · 111 in chain B");
	await expect(said(page)).toContainText(" · 111 in chain B");
	for (let i = 0; i < 12; i++) await page.keyboard.press("+");
	await still(page);
	await expect(rings).toHaveCount(1);
	await expect(inModel(page).getByText(/^Chain B( 5′)?$/)).toHaveCount(1);
	await page.keyboard.press("Space");
	await expect(said(page)).toContainText(". In chain B, also in chain A");
	await expect(page.locator("[data-slot=copies]")).toHaveText(
		"in chain B, also in chain A",
	);
	// The drawing is of all of them.
	await drawing(page).focus();
	await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toContainText(" · 112 in chains A and B");
	await page.keyboard.press("Escape");
	await expect(rings).toHaveCount(2);
	// Close up there is room for one of them, and the person is on that one then.
	await page.keyboard.press("g");
	await page.keyboard.press(`${MOD}+a`);
	await page.keyboard.type("5");
	await page.keyboard.press("Enter");
	await expect(readout(page)).toHaveText(/ · 105 in chain [AB]$/);
	await expect(rings).toHaveCount(1);
});

test("what is hidden does not leave an empty pane, and comes back with a word", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
		await expect(model(page)).toBeFocused();
	};
	await goes("A:110");
	for (let i = 0; i < 12; i++) await page.keyboard.press("+");
	await still(page);
	await page.getByRole("button", { name: /^Parts/ }).click();
	await page.getByRole("menuitemcheckbox", { name: "Chain A" }).click();
	await page.keyboard.press("Escape");
	await expect(label(page, "Chain B 5′")).toBeVisible();
	// The cursor is in the copy that is left, and says so of the file.
	await expect(model(page)).toHaveAccessibleDescription(
		/Hidden: Chain A\. .*The cursor is on G10 · .* · 110 in chain B\./,
	);
	await model(page).focus();
	await page.keyboard.press("0");
	await page.keyboard.press("0");
	await still(page);
	// What is hidden elsewhere moves nobody away from what they look at, also where that is not the record.
	const name = await label(page, "Chain P").first().boundingBox();
	if (!name) throw new Error("the protein has its name");
	await page.mouse.move(name.x + name.width / 2, name.y - 8);
	for (let i = 0; i < 16; i++) await page.mouse.wheel(0, -100);
	await still(page);
	await expect(label(page, /^(Chain [AB]|5′|3′)/)).toHaveCount(0);
	const placeOfProtein = async () => {
		const box = await label(page, "Chain P").first().boundingBox();
		return box && [Math.round(box.x), Math.round(box.y)];
	};
	const there = await placeOfProtein();
	await page.getByRole("button", { name: /^Parts/ }).click();
	await page.getByRole("menuitemcheckbox", { name: /^MG/ }).click();
	await page.keyboard.press("Escape");
	await still(page);
	expect(await placeOfProtein()).toEqual(there);
	await model(page).focus();
	await goes("A:112");
	await expect(said(page)).toContainText("Chain A is shown again");
	await expect(said(page)).toContainText("112 in chain A");
});

test("either view can be closed, and both: then the tracks have all of the room", async ({
	page,
}) => {
	await opens(page);
	await button(page, "2D").click();
	await expect(drawing(page)).toHaveCount(0);
	const tracks = page.getByRole("application", { name: /sequence$/ });
	const heightOf = async () => (await tracks.boundingBox())?.height ?? 0;
	expect(await heightOf()).toBeLessThan(200);
	await button(page, "3D").click();
	await expect(model(page)).toHaveCount(0);
	await expect(button(page, "3D")).toHaveAttribute("aria-pressed", "false");
	expect(await heightOf()).toBeGreaterThan(500);
	await button(page, "2D").click();
	await expect(drawing(page)).toBeVisible();
	expect(await heightOf()).toBeLessThan(200);
});

test("each part of the file can be hidden and shown again, but for the last copy", async ({
	page,
}) => {
	await opens(page, "complex");
	const parts = page.getByRole("button", { name: /^Parts/ });
	const item = (name: string) => page.getByRole("menuitemcheckbox", { name });
	await parts.click();
	await expect(item("Chain P")).toHaveAttribute("aria-checked", "true");
	await item("Chain P").click();
	// It stays open for the next one.
	await item("MG").click();
	await expect(item("MG")).toHaveAttribute("aria-checked", "false");
	await item("Chain A").click();
	await expect(item("Chain B")).toHaveAttribute("aria-disabled", "true");
	await expect(item("Chain B")).toContainText("One copy of RNA-001 stays");
	await item("Chain B").click({ force: true });
	await expect(item("Chain B")).toHaveAttribute("aria-checked", "true");
	await page.keyboard.press("Escape");
	await expect(parts).toHaveText("Parts · 3 hidden");
	await expect(parts).toBeFocused();
	await expect(label(page, "Chain P")).toHaveCount(0);
	await expect(label(page, "MG")).toHaveCount(0);
	await expect(label(page, "BNZ")).toHaveCount(1);
	await expect(label(page, "Chain B 5′")).toHaveCount(1);
	await expect(model(page)).toHaveAccessibleDescription(
		/^Chain B is RNA-001\. Also in the file: BNZ\. All 21 pairs in chain B: base centres 4.3 Å apart · hydrogen bonds not checked\. Hidden: Chain A, Chain P, MG\. /,
	);
	await shows(page, "Ribbon", "Table");
	await expect(table(page)).toHaveAttribute("aria-rowcount", `${72 + 1 + 1}`);
	await shows(page, "Table", "Ribbon");
	// What is asked for is shown again.
	// The view takes the focus a moment after the menu has gone, and would take it from "Go to".
	await expect(model(page)).toBeFocused();
	await page.keyboard.press("g");
	await page.keyboard.type("A:110");
	await page.keyboard.press("Enter");
	await expect(parts).toHaveText("Parts · 2 hidden");
	await expect(label(page, "Chain A 5′")).toHaveCount(1);
	await expect(readout(page)).toContainText(" · 110 in chain A");
	await parts.click();
	await page.getByRole("menuitem", { name: "Everything" }).click();
	await expect(parts).toHaveText("Parts");
	await expect(model(page)).toBeFocused();
	await parts.click();
	await page.getByRole("menuitem", { name: "Only RNA-001" }).click();
	await expect(parts).toHaveText("Parts · 3 hidden");
	await expect(said(page)).toHaveText("Only RNA-001 is shown");
	// In the table the person stays on their row, wherever that is then.
	await shows(page, "Ribbon", "Table");
	await table(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.press(`${MOD}+a`);
	await page.keyboard.type("B:110");
	await page.keyboard.press("Enter");
	await expect(table(page)).toBeFocused();
	await parts.click();
	await item("Chain A").click();
	await page.keyboard.press("Escape");
	const id = await table(page).getAttribute("aria-activedescendant");
	await expect(page.locator(`[id="${id}"]`)).toHaveText(/^✓B110G10/);
	// In two narrow panes the head is one line, and nothing of it is cut.
	await shows(page, "Table", "Ribbon");
	await page.setViewportSize({ width: 700, height: 732 });
	const head = async (name: string | RegExp) => {
		const box = await inModel(page).getByRole("button", { name }).boundingBox();
		if (!box) throw new Error(`${name} is not there`);
		return box;
	};
	await expect(parts).toHaveAccessibleName("Parts · 4 hidden");
	const [form, hides, labels] = [
		await head("Shown as: Ribbon"),
		await head(/^Parts/),
		await head("Labels"),
	];
	expect(hides.y).toBe(form.y);
	expect(labels.y).toBe(form.y);
	const pane = await inModel(page).boundingBox();
	expect(labels.x + labels.width).toBeLessThan(
		(pane?.x ?? 0) + (pane?.width ?? 0),
	);
	// A file with one chain and nothing else has nothing to hide.
	await opens(page);
	await expect(parts).toHaveCount(0);
});

test("a pair that the model does not make is said where it is selected", async ({
	page,
}) => {
	await page.goto("/?structure=pseudoknot&model");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	const notes = page.locator("[data-slot=note]");
	// Whoever only looks has to know it too.
	await expect(notes).toHaveText(
		"Far apart in the model: 4 of 10 pairs (Pseudoknot 1), 41–69 Å between the nearest atoms",
	);
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("Pseudoknot 1");
	await page.keyboard.press("Enter");
	await expect(notes).toHaveText(
		"Far apart in the model: all 4 pairs, 41–69 Å between the nearest atoms",
	);
	await expect(said(page)).toContainText(
		"Far apart in the model: all 4 pairs, 41–69 Å between the nearest atoms",
	);
	await expect(readout(page)).toContainText(" · 68.7 Å from C18 in the model");
	// Pressed it leads there, and then it is told only.
	await page.keyboard.press("Escape");
	await notes.click();
	await expect(selection(page)).toHaveText(
		"Pseudoknot 1 of PK-1: 2–5 and 15–18, 4 pairs",
	);
	await expect(readout(page)).toHaveText("");
	await expect(model(page)).toBeFocused();
	await expect(notes).toHaveText(
		"Far apart in the model: all 4 pairs, 41–69 Å between the nearest atoms",
	);
	expect(await notes.evaluate(({ tagName }) => tagName)).toBe("P");
	await notes.hover();
	await expect(page.getByRole("tooltip")).toContainText(
		"Here the centres of their bases are more than 12 Å apart.",
	);
	// That all is well is told too, and is no button.
	await page.keyboard.press("g");
	await page.keyboard.type("Stem 1");
	await page.keyboard.press("Enter");
	await expect(notes).toHaveText(
		"All 6 pairs in the model: base centres 4.3 Å apart · hydrogen bonds not checked",
	);
	expect(await notes.evaluate(({ tagName }) => tagName)).toBe("P");
	await expect(said(page)).toContainText("Stem 1 of PK-1");
	await expect(said(page)).not.toContainText("Å apart");
});

test("a name in the model is pressed for what it names", async ({ page }) => {
	await opens(page, "complex");
	const presses = async (
		text: string,
		modifiers: ("Shift" | "ControlOrMeta")[] = [],
	) => {
		await still(page);
		const boxOf = async () => label(page, text).first().boundingBox();
		// The button in the corner comes a moment after what is selected, and the words make room for it.
		let was = await boxOf();
		await expect(async () => {
			await page.waitForTimeout(400);
			const now = await boxOf();
			const isStill = JSON.stringify(now) === JSON.stringify(was);
			was = now;
			expect(isStill).toBe(true);
		}).toPass();
		const box = was;
		if (!box) throw new Error(`${text} is not there`);
		const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		await page.mouse.move(at.x, at.y);
		await expect(label(page, text).first()).toHaveAttribute(
			"data-over",
			"true",
		);
		await expect(model(page)).toHaveCSS("cursor", "pointer");
		for (const key of modifiers) await page.keyboard.down(key);
		await page.mouse.click(at.x, at.y);
		for (const key of modifiers) await page.keyboard.up(key);
	};
	await presses("Chain A 5′");
	// The whole chain, also over what the file lacks of it; and it is this chain that is outlined and spoken of.
	await expect(selection(page)).toHaveText("72 nt of RNA-001 (1–72)");
	await expect(page.locator("[data-slot=copies]")).toHaveText(
		"69 of 72 in chain A, also all in chain B",
	);
	await presses("17–19 missing");
	await expect(selection(page)).toHaveText("3 nt of RNA-001 (17–19)");
	await expect(page.locator("[data-slot=copies]")).toHaveText("in chain B");
	// They are in the other copy, and named there.
	await presses("A19");
	await expect(selection(page)).toHaveText("A19 of RNA-001");
	await expect(readout(page)).toHaveText(/^A19 · .* · 119 in chain B$/);
	await presses("17–19 missing", ["ControlOrMeta"]);
	await expect(selection(page)).toHaveText("3 nt of RNA-001 (17–19)");
	await presses("BNZ", ["ControlOrMeta"]);
	await expect(selection(page)).toHaveText(
		"BNZ 201 in chain L and 3 nt of RNA-001 (17–19)",
	);
	await presses("Chain P");
	await expect(readout(page)).toHaveText(
		"Chain P · nothing of RNA-001 within 4 Å: the nearest is G2 in chain A, 27.2 Å away",
	);
	await expect(selection(page)).toHaveText("Chain P");
	// What is missing is told also without names, and a drag that begins on a word turns the model.
	await button(page, "Clear").click();
	await button(page, "Labels").last().click();
	const all = inModel(page).locator("[data-label]");
	await expect(all).toHaveText(["17–19 missing"]);
	await expect(inModel(page).locator("[data-slot=gap]")).toHaveCount(1);
	const before = await still(page);
	const box = await all.boundingBox();
	if (!box) throw new Error("it is there");
	await page.mouse.move(box.x + 20, box.y + 8);
	await page.mouse.down();
	await page.mouse.move(box.x + 120, box.y + 8, { steps: 4 });
	await page.mouse.up();
	expect(differs(before, await still(page))).toBeGreaterThan(0.3);
	await expect(selection(page)).not.toContainText("nt of");
});

test("the base that the keyboard is on has its name, and its end is not named twice", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	};
	await expect(label(page, "Chain A 5′ A1")).toHaveCount(1);
	// The number that the file has, in one of its chains.
	await goes("B110");
	await expect(readout(page)).toHaveText(/^G10 · .* · 110 in chain B$/);
	// It is selected, and that it is in both.
	await expect(label(page, "G10")).toHaveCount(2);
	await expect(label(page, /^Chain A 5′$/)).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(label(page, "G10")).toHaveCount(1);
	await page.keyboard.press("ArrowRight");
	await expect(label(page, "C11")).toHaveCount(1);
	await expect(label(page, "G10")).toHaveCount(0);
	await goes("Stem 1");
	await expect(label(page, "Chain A 5′ A1")).toHaveCount(1);
	await expect(label(page, /^3′ U72$/)).toHaveCount(2);
	await expect(label(page, /^(A1|U72)$/)).toHaveCount(0);
	// With the pointer there is no cursor that this could be the name of.
	await page.keyboard.press("Escape");
	await page.mouse.move(400, 300);
	await page.mouse.click(400, 300);
	await expect(label(page, /A1$/)).toHaveCount(0);
	// A chain that was hidden comes back when it is asked for, and it is seen why.
	await button(page, "Parts").click();
	await page.getByRole("menuitemcheckbox", { name: /^Chain A/ }).click();
	await page.keyboard.press("Escape");
	await expect(label(page, /^Chain A/)).toHaveCount(0);
	// The menu gives the keyboard back a moment after it has closed.
	await expect(page.getByRole("button", { name: /^Parts/ })).toBeFocused();
	await goes("A:110");
	await expect(readout(page)).toHaveText(
		/^Chain A is shown again · G10 · paired with C31 · /,
	);
	await expect(label(page, /^Chain A/)).toHaveCount(1);
});

test("a view that is opened again is as it was left, also in a narrower window", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	for (let i = 0; i < 3; i++) await page.keyboard.press("Alt+ArrowLeft");
	for (let i = 0; i < 3; i++) await page.keyboard.press("+");
	await button(page, "Labels").last().click();
	await page.mouse.move(5, 5);
	const left = await still(page);
	const wide = page.viewportSize();
	const opened = button(page, "3D");
	await opened.click();
	await expect(model(page)).toHaveCount(0);
	await opened.click();
	await expect(model(page)).toBeVisible();
	expect(differs(left, await still(page))).toBeLessThan(0.05);
	await expect(button(page, "Labels").last()).toHaveAttribute(
		"aria-pressed",
		"false",
	);
	// The drawing was opened last, and is what a narrow window shows.
	await button(page, "2D").click();
	await button(page, "2D").click();
	await page.setViewportSize({ width: 600, height: 892 });
	await expect(model(page)).toHaveCount(0);
	if (wide) await page.setViewportSize(wide);
	await expect(model(page)).toBeVisible();
	expect(differs(left, await still(page))).toBeLessThan(0.05);
	// All of it is still what Fit leads to.
	await button(page, "Fit").last().click();
	await expect(label(page, /./)).toHaveCount(0);
	await button(page, "Labels").last().click();
	await expect(label(page, "5′")).toHaveCount(1);
});

test("whoever is on one copy is told so, and stays on it", async ({ page }) => {
	await opens(page, "complex");
	await model(page).focus();
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
		await expect(model(page)).toBeFocused();
	};
	const rings = inModel(page).locator("[data-slot=drawing-cursor]");
	await expect(readout(page)).toHaveText(/ · 101 in chains A and B$/);
	await expect(rings).toHaveCount(2);
	await goes("B:110");
	await goes("45");
	await expect(readout(page)).toHaveText(/^C45 · .* · 145 in chain B$/);
	await expect(rings).toHaveCount(1);
	// What this chain lacks is no part of what it has.
	await goes("A:115-122");
	await expect(readout(page)).toHaveText("115–116 and 120–122 in chain A");
	await expect(page.locator("[data-slot=copies]")).toHaveText(
		"5 of 8 in chain A, also all in chain B",
	);
	await expect(said(page)).toContainText(
		"Not in chain A: 17–19 (would be 117–119",
	);
	await expect(said(page)).toContainText(
		/\. 5 of 8 in chain A, also all in chain B/,
	);
	// It has no A18, and the other one has: whoever asks for it is told where it is.
	await goes("18");
	await expect(readout(page)).toHaveText(/ · 118 in chain B · not in chain A$/);
	// Going on in the other view is going on in all of them.
	await drawing(page).focus();
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toHaveText(/ · 120 in chains A and B$/);
	// Where there is room for one, what is asked for by name is seen in one: it is said which.
	await page.keyboard.press("Escape");
	await page.setViewportSize({ width: 900, height: 772 });
	await model(page).focus();
	for (let i = 0; i < 9; i++) await page.keyboard.press("+");
	await page.waitForTimeout(400);
	await goes("Stem 2");
	await expect(said(page)).toHaveText(
		/^Stem 2 of RNA-001: .*\. Chain [AB] is in view/,
	);
	const [, one] =
		/Chain ([AB]) is/.exec((await said(page).textContent()) ?? "") ?? [];
	await expect(readout(page)).toHaveText(new RegExp(` · 110 in chain ${one}$`));
	await expect(
		inModel(page).getByRole("button", { name: /Go to chain/ }),
	).toHaveText(`Go to chain ${one === "A" ? "B" : "A"}`);
	// Of a single base it is said at once where it is seen, and not first that it is in both.
	await drawing(page).focus();
	await page.keyboard.press("ArrowRight");
	await model(page).focus();
	await page.waitForTimeout(400);
	await goes("45");
	await expect(said(page)).toHaveText(
		/^C45 · .* · 145 in chain ([AB]) · selected\. Chain \1 is in view/,
	);
});

test("T goes from copy to copy, and says that it turned only where it did", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("A:135");
	await page.keyboard.press("Enter");
	await page.keyboard.press("s");
	await expect(selection(page)).toContainText("Stem 3 of RNA-001");
	let before = await still(page);
	const chains: string[] = [];
	const lies: string[] = [];
	for (let i = 0; i < 6; i++) {
		await page.keyboard.press("t");
		await expect(said(page)).toHaveText(/selection/);
		const now = await still(page);
		const text = (await said(page).textContent()) ?? "";
		if (/^(Turned|Closer)/.test(text) !== differs(before, now) > 0.05)
			lies.push(text);
		chains.push(/chain ([AB])/.exec(text)?.[1] ?? "");
		before = now;
	}
	expect(lies).toEqual([]);
	expect(chains.slice(2).join("")).toMatch(/^(ABAB|BABA)$/);
	// One copy is turned to again and again, and it is in view.
	await opens(page);
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("Stem 3");
	await page.keyboard.press("Enter");
	for (let i = 0; i < 3; i++) {
		await page.keyboard.press("t");
		await still(page);
	}
	await expect(said(page)).toHaveText(/^The selection is in view/);
});

test("the line below tells what is so now, and not what was", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	await page.keyboard.press(`${MOD}+z`);
	await expect(readout(page)).toHaveText(
		"There is no earlier selection to bring back",
	);
	await page.keyboard.press("Alt+ArrowLeft");
	await expect(readout(page)).toHaveText(/^A1 · /);
	for (let i = 0; i < 20; i++) await page.keyboard.press("-");
	await expect(readout(page)).toHaveText("It does not get any smaller");
	await page.keyboard.press("0");
	await expect(readout(page)).toHaveText(/^A1 · /);
});

test("what was cleared last is what can be had back, but for a stray base", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
		await expect(model(page)).toBeFocused();
	};
	const back = page.getByRole("button", { name: /^Select .* again$/ });
	await goes("1-31");
	await page.keyboard.press("Escape");
	await expect(back).toHaveText("Select 1–31 again");
	await goes("Stem 2");
	await page.keyboard.press("Escape");
	await expect(back).toHaveText("Select Stem 2 again");
	await expect(said(page)).toContainText(
		"Select again brings back 10–15 and 26–31",
	);
	await back.click();
	await expect(selection(page)).toContainText("Stem 2 of RNA-001");
	await expect(back).toHaveText("Select 1–31 again");
	await page.keyboard.press("Escape");
	// One base is found again sooner than it is restored, and so is everything.
	await goes("1-31");
	await page.keyboard.press("Home");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toHaveText("A1 of RNA-001");
	await page.keyboard.press("Escape");
	await expect(back).toHaveText("Select 1–31 again");
	await page.keyboard.press(`${MOD}+a`);
	await page.keyboard.press("Escape");
	await expect(back).toHaveText("Select 1–31 again");
});

test("a step on tells what is selected and where the keyboard is, not that this base came back", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	for (const text of ["51", "5, 51", "5, 10, 51"]) {
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	}
	await expect(selection(page)).toHaveText("3 nt of RNA-001: 5, 10 and 51");
	await page.keyboard.press(`${MOD}+z`);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("A51 of RNA-001");
	await page.waitForTimeout(400);
	await page.keyboard.press(`${MOD}+Shift+z`);
	await expect(said(page)).toHaveText(
		/^2 nt of RNA-001: 5 and 51\. The cursor is on [ACGU]\d+/,
	);
});

test("Escape leads back to the button that was pressed, and G is a key of every button here", async ({
	page,
}) => {
	await opens(page);
	const goTo = button(page, "Go to…");
	await goTo.focus();
	await page.keyboard.press("Enter");
	const field = page.getByRole("textbox", { name: "Go to" });
	await expect(field).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(goTo).toBeFocused();
	// With its key the person goes on where they were.
	await model(page).focus();
	await page.keyboard.press("g");
	await expect(field).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(model(page)).toBeFocused();
	const colours = button(page, "Colour by SHAPE");
	await colours.focus();
	await page.keyboard.press("?");
	await expect(page.getByRole("dialog", { name: "Keys" })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog", { name: "Keys" })).toHaveCount(0);
	await expect(colours).toBeFocused();
	await page.keyboard.press("g");
	await expect(field).toBeFocused();
	await page.keyboard.type("Stem 1");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toContainText("Stem 1 of RNA-001");
});

test("no name of a base lies under the ring of the keyboard", async ({
	page,
}) => {
	const under: string[] = [];
	const walks = async (stem: string, zoom: number, steps: number) => {
		await model(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(stem);
		await page.keyboard.press("Enter");
		for (let i = 0; i < zoom; i++) await page.keyboard.press("+");
		for (let i = 0; i < steps; i++) {
			await page.keyboard.press("ArrowRight");
			await still(page);
			// The words are placed anew once the model stands still.
			await page.waitForTimeout(200);
			under.push(
				...(await inModel(page).evaluate((at) => {
					const rings = [
						...at.querySelectorAll("[data-slot=drawing-cursor]"),
					].map((one) => one.getBoundingClientRect());
					return [...at.querySelectorAll("[data-label]")].flatMap((word) => {
						const box = word.getBoundingClientRect();
						const isUnder = rings.some((ring) => {
							const x = ring.x + ring.width / 2;
							const y = ring.y + ring.height / 2;
							const right = Math.max(box.left - x, 0, x - box.right);
							const down = Math.max(box.top + 6 - y, 0, y - box.bottom + 6);
							return Math.hypot(right, down) < ring.width / 2 - 3;
						});
						return isUnder ? [word.textContent ?? ""] : [];
					});
				})),
			);
		}
	};
	await opens(page);
	// Here C60 stands on its own base, next to C35.
	await walks("Stem 3", 0, 6);
	await walks("Stem 1", 0, 5);
	await opens(page, "complex");
	await walks("Stem 2", 0, 7);
	expect(under).toEqual([]);
});

test("after a click on a stem the line tells of no base in it", async ({
	page,
}) => {
	await opens(page);
	await drawing(page).getByText("Stem 2", { exact: true }).click();
	await page.mouse.move(5, 5);
	await expect(selection(page)).toContainText("Stem 2 of RNA-001");
	await expect(readout(page)).toHaveText("");
	// With the keyboard the cursor is seen, and told.
	await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toHaveText(/^[ACGU]\d+ · /);
	await page.keyboard.press(`${MOD}+a`);
	await page.mouse.click(400, 600);
	await page.mouse.move(5, 5);
	await expect(selection(page)).toHaveText("72 nt of RNA-001 (1–72)");
	await expect(readout(page)).toHaveText("");
});

test("in the table a run stays in its chain, and a key on a row that is no base is for no other", async ({
	page,
}) => {
	await opens(page, "complex");
	await shows(page, "Ribbon", "Table");
	const rows = table(page);
	await rows.focus();
	const row = async () => {
		const id = await rows.getAttribute("aria-activedescendant");
		return (await page.locator(`[id="${id}"]`).textContent())?.trim();
	};
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
		await expect(rows).toBeFocused();
	};
	// The row of the chain that was asked for, from wherever the person was.
	await goes("B:130");
	expect(await row()).toMatch(/^✓B130/);
	await expect(said(page)).toContainText("130 in chain B");
	await goes("A:105");
	expect(await row()).toMatch(/^✓A105/);
	await expect(said(page)).toContainText("105 in chain A");
	await goes("B:101");
	await page.keyboard.press("Escape");
	await page.keyboard.press("Shift+ArrowUp");
	await expect(said(page)).toHaveText("This is the first row of chain B");
	await expect(selection(page)).not.toContainText("nt of");
	await page.keyboard.press("Shift+End");
	expect(await row()).toMatch(/^✓?B172/);
	await expect(selection(page)).toHaveText("72 nt of RNA-001 (1–72)");
	// The next copy, and round again.
	await goes("A:110-112");
	await expect(said(page)).toContainText("3 nt of RNA-001 (10–12)");
	await page.keyboard.press("t");
	await expect(said(page)).toContainText(/^G10 · .* · 110 in chain B/);
	expect(await row()).toMatch(/^✓?B110/);
	await page.keyboard.press("t");
	await expect(said(page)).toContainText(/^G10 · .* · 110 in chain A/);
	// The cursor goes with it: a key after that is for the row that is seen.
	await goes("B:110-112");
	for (let i = 0; i < 3; i++) await page.keyboard.press("PageDown");
	await page.keyboard.press("t");
	expect(await row()).toMatch(/^✓?B110/);
	await page.keyboard.press("Space");
	await expect(said(page)).toHaveText(/^G10 taken out\. /);
	await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toContainText(" · 131 in chain B");
	await page.keyboard.press("n");
	await expect(readout(page)).toContainText(" in chain B");
	await page.keyboard.press("End");
	for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowUp");
	expect(await row()).toMatch(/^P10ARG/);
	await expect(readout(page)).toHaveText(
		"ARG 10 in chain P · not part of RNA-001 · 32.1 Å from G2 in chain A",
	);
	await expect(rows).toHaveAccessibleDescription(
		/The cursor is on ARG 10 in chain P · not part of RNA-001/,
	);
	for (const key of ["ArrowRight", "ArrowLeft", "n", "Shift+N"]) {
		await page.keyboard.press(key);
		await expect(said(page)).toHaveText(
			"ARG 10 is not part of RNA-001: it has no partner, stem or loop there",
		);
		expect(await row()).toMatch(/^P10ARG/);
	}
	// A run does not go on over what cannot be selected.
	await page.keyboard.press("Shift+ArrowUp");
	await expect(said(page)).toHaveText(
		/^[A-Z]{3} 9 is not part of RNA-001: a range goes from base to base$/,
	);
	expect(await row()).toMatch(/^P10ARG/);
	// In the drawing the person is on the base that they left, and here on this row again.
	await drawing(page).focus();
	await expect(readout(page)).toHaveText(/^[ACGU]\d+ · /);
	await expect(drawing(page)).toHaveAccessibleDescription(
		/The cursor is on [ACGU]\d+ · /,
	);
	await rows.focus();
	await expect(readout(page)).toHaveText(
		"ARG 10 in chain P · not part of RNA-001 · 32.1 Å from G2 in chain A",
	);
	expect(await row()).toMatch(/^P10ARG/);
	// And so they are in the model.
	await shows(page, "Table", "Ribbon");
	await model(page).focus();
	await expect(model(page)).toHaveAccessibleDescription(
		/The cursor is on [ACGU]\d+ · /,
	);
});

test("coming closer keeps the cursor of the keyboard where it is, and Alt with Shift moves the model", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	await page.keyboard.press("End");
	const cursor = inModel(page).locator("[data-slot=drawing-cursor]");
	const middle = async () => {
		await still(page);
		const box = await cursor.boundingBox();
		if (!box) throw new Error("the cursor cannot be seen");
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	};
	const before = await middle();
	for (let i = 0; i < 6; i++) await page.keyboard.press("+");
	const near = await middle();
	expect(Math.hypot(near.x - before.x, near.y - before.y)).toBeLessThan(12);
	await page.keyboard.press("Alt+Shift+ArrowLeft");
	await expect(said(page)).toHaveText("Moved left");
	const left = await middle();
	expect(left.x - near.x).toBeLessThan(-40);
	expect(Math.abs(left.y - near.y)).toBeLessThan(4);
	await page.keyboard.press("Alt+Shift+ArrowDown");
	expect((await middle()).y - left.y).toBeGreaterThan(40);
});

test("a step back says what is selected now, and does not offer it again", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	await page.keyboard.press("Home");
	for (let i = 0; i < 9; i++) await page.keyboard.press("Shift+ArrowRight");
	await expect(selection(page)).toHaveText("10 nt of RNA-001 (1–10)");
	// Of several bases one is left: it was not added.
	await page.keyboard.press("Enter");
	// On a slow machine the last step and this one are told together, and then the base is told as one that was gone to.
	await expect(said(page)).toHaveText(
		/^(G10 of RNA-001|G10 · .* · selected)\. Select again brings back 1–10$/,
	);
	await page.keyboard.press("Space");
	await page.keyboard.press(`${MOD}+z`);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("10 nt of RNA-001 (1–10)");
	// The run was one step, however many keys made it.
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).not.toContainText("nt of");
	await page.keyboard.press(`${MOD}+Shift+z`);
	await page.keyboard.press(`${MOD}+Shift+z`);
	await expect(said(page)).toContainText("G10 of RNA-001");
	await expect(said(page)).not.toContainText("Select again");
});

test("close up the model goes with the cursor of the keyboard", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	for (let i = 0; i < 9; i++) await page.keyboard.press("+");
	const cursor = inModel(page).locator("[data-slot=drawing-cursor]");
	const pane = await model(page).boundingBox();
	if (!pane) throw new Error("there is no model");
	const out: number[] = [];
	for (let position = 2; position < 30; position++) {
		await page.keyboard.press("ArrowRight");
		await still(page);
		const box = await cursor.boundingBox();
		const isIn =
			box &&
			box.x + box.width / 2 > pane.x &&
			box.x + box.width / 2 < pane.x + pane.width &&
			box.y + box.height / 2 > pane.y &&
			box.y + box.height / 2 < pane.y + pane.height;
		if (!isIn) out.push(position);
	}
	expect(out).toEqual([]);
});

test("in a large model what is gone to is brought closer", async ({ page }) => {
	// Without a graphics card a model of this size is slow to draw.
	test.slow();
	await page.setViewportSize({ width: 760, height: 592 });
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto("/?structure=large&model");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await model(page).focus();
	const cursor = inModel(page).locator("[data-slot=drawing-cursor]");
	const wide = async () => (await cursor.boundingBox())?.width ?? 0;
	await expect.poll(wide).toBeGreaterThan(10);
	// Far away every ring has its least size.
	const least = await wide();
	await page.keyboard.press("g");
	await page.keyboard.type("Stem 33");
	await page.keyboard.press("Enter");
	await expect.poll(wide).toBeGreaterThan(least + 4);
	await expect(model(page)).toHaveAttribute("data-where", "seen");
	// Its own menu, and a T, do the same from anywhere.
	await page.keyboard.press("0");
	await expect.poll(wide).toBeCloseTo(least, 1);
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText("Closer to the selection");
	await expect.poll(wide).toBeGreaterThan(least + 4);
	// Without a selection it goes to the base that the person is on.
	await page.keyboard.press("Escape");
	await page.keyboard.press("0");
	await expect.poll(wide).toBeCloseTo(least, 1);
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText("Closer to A606");
	await expect.poll(wide).toBeGreaterThan(least + 4);
});

test("with less motion the model has the same colours", async ({
	browser,
	page,
}) => {
	const selects = async (at: Page) => {
		await opens(at);
		await drawing(at).getByText("Stem 2", { exact: true }).click();
		await expect(selection(at)).toContainText("Stem 2 of RNA-001: ");
		await at.mouse.move(2, 2);
		return still(at);
	};
	const usual = await selects(page);
	const context = await browser.newContext({
		baseURL: DEV,
		viewport: { width: 1200, height: 812 },
		reducedMotion: "reduce",
	});
	expect(differs(usual, await selects(await context.newPage()))).toBeLessThan(
		0.05,
	);
	await context.close();
});

test("without WebGL there is the table, and the menu says why", async ({
	page,
}) => {
	await page.addInitScript(() => {
		const own = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (
			this: HTMLCanvasElement,
			kind: string,
			...rest: unknown[]
		) {
			return kind === "webgl2"
				? null
				: (own as (...all: unknown[]) => unknown).call(this, kind, ...rest);
		} as typeof own;
	});
	await page.goto("/?structure=RNA-001&model");
	await expect(table(page)).toBeVisible({ timeout: 30_000 });
	await button(page, "Shown as: Table").click();
	const ribbon = page.getByRole("menuitemradio", { name: /^Ribbon/ });
	await expect(ribbon).toHaveAttribute("aria-disabled", "true");
	await expect(page.getByRole("menu")).toContainText(
		"This window cannot draw in 3D",
	);
});

test("when the system takes the drawing away it comes back as it was", async ({
	page,
}) => {
	await opens(page);
	await drawing(page).getByText("Stem 2", { exact: true }).click();
	await model(page).focus();
	await page.keyboard.press("Alt+ArrowUp");
	const before = await still(page);
	await model(page)
		.locator("canvas")
		.evaluate(async (at: HTMLCanvasElement) => {
			const lost = at.getContext("webgl2")?.getExtension("WEBGL_lose_context");
			if (!lost) throw new Error("it cannot be taken away here");
			const gone = new Promise((done) =>
				at.addEventListener("webglcontextlost", done, { once: true }),
			);
			lost.loseContext();
			await gone;
			await new Promise((done) => setTimeout(done, 100));
			lost.restoreContext();
			at.dataset.back = "yes";
		});
	await expect
		.poll(async () => differs(before, await picture(page)))
		.toBeLessThan(0.05);
	// It is the same one, also after the time in which a new one would have been made.
	await page.waitForTimeout(1300);
	await expect(model(page).locator("canvas[data-back]")).toHaveCount(1);
	await expect(page.locator("[data-slot=selection]")).toContainText("Stem 2");
});

test("in a narrow window one view shows, and its button says which", async ({
	page,
}) => {
	await opens(page);
	await expect(button(page, "2D")).toHaveAttribute("aria-pressed", "true");
	await expect(button(page, "3D")).toHaveAttribute("aria-pressed", "true");
	await button(page, "3D").click();
	await expect(model(page)).toHaveCount(0);
	await expect(drawing(page)).toBeVisible();
	await button(page, "3D").click();
	await expect(model(page)).toBeVisible();
	await page.setViewportSize({ width: 560, height: 812 });
	await expect(inModel(page).or(drawing(page))).toHaveCount(1);
	const isThree = (await model(page).count()) === 1;
	await expect(button(page, isThree ? "3D" : "2D")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	const other = isThree ? "2D" : "3D";
	await expect(button(page, other)).toHaveAttribute("aria-pressed", "false");
	await button(page, other).click();
	await expect(button(page, other)).toHaveAttribute("aria-pressed", "true");
	await expect(button(page, isThree ? "3D" : "2D")).toHaveAttribute(
		"aria-pressed",
		"false",
	);
});

const where = (page: Page) => model(page).getAttribute("data-where");
/** The rod, seen as it is at first, with these bases selected. */
async function opensRod(page: Page, bases: string) {
	await page.goto("/?structure=rod&model");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type(bases);
	await page.keyboard.press("Enter");
	await expect(selection(page)).toContainText("nt of HP-2");
	await still(page);
	for (let i = 0; i < 2; i++) {
		await page.keyboard.press("0");
		await still(page);
	}
}

test("a second press of Fit counts while the first is still under way, and a move that is cut short is done", async ({
	page,
}) => {
	await opens(page);
	const first = await still(page);
	await model(page).focus();
	await page.keyboard.press("Alt+ArrowUp");
	await page.keyboard.press("+");
	await still(page);
	await page.keyboard.press("0");
	await page.keyboard.press("0");
	await expect(said(page)).toHaveText("All of it is in view, as at first");
	expect(differs(first, await still(page))).toBe(0);
	await page.keyboard.press("Alt+ArrowUp");
	await still(page);
	await button(page, "Fit").last().dblclick();
	expect(differs(first, await still(page))).toBe(0);
	// Cut short, it still is as large as there is room for: also when there is more.
	await drawing(page).getByText("Hairpin loop 2", { exact: true }).click();
	await model(page).focus();
	for (let i = 0; i < 5; i++) await page.keyboard.press("Alt+ArrowLeft");
	await still(page);
	await page.keyboard.press("g");
	await page.keyboard.type("Hairpin loop 1");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Alt+ArrowUp");
	await page.setViewportSize({ width: 1200, height: 1072 });
	await still(page);
	await page.keyboard.press("+");
	await expect(said(page)).toHaveText("125 % of its size in full view");
});

test("tilted out of the pane, what is selected is brought back with all of the model", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1400, height: 556 });
	await opensRod(page, "1-2");
	for (const key of ["Alt+ArrowLeft", "Alt+ArrowUp"])
		for (let i = 0; i < 6; i++) await page.keyboard.press(key);
	const goes = page.getByRole("button", {
		name: "Go to selection",
		exact: true,
	});
	await expect.poll(() => where(page)).toBe("outside");
	await goes.click();
	await expect.poll(() => where(page)).toBe("seen");
	await still(page);
	// As long as there is more to be seen of it the button stays, and the next press leads all the way.
	if (await goes.count()) await goes.click();
	await expect(goes).toHaveCount(0);
	await still(page);
	expect(await where(page)).toBe("seen");
	for (const text of ["G1", "G2"])
		await expect(label(page, text).first()).toBeAttached();
});

test("what stands behind the rest is said to be there, and has no name on what hides it", async ({
	page,
}) => {
	await opensRod(page, "65-66");
	const first = `${RECORDS.rod.sequence[64]}65`;
	await expect(label(page, first)).toHaveCount(1);
	for (let i = 0; i < 6; i++) await page.keyboard.press("Alt+ArrowLeft");
	const goes = page.getByRole("button", {
		name: "Go to selection",
		exact: true,
	});
	await expect.poll(() => where(page)).toBe("behind");
	await expect(goes).toBeVisible();
	await still(page);
	await expect(label(page, first)).toHaveCount(0);
	await page.keyboard.press("t");
	await expect(goes).toHaveCount(0);
	await expect(label(page, first)).toHaveCount(1);
	// One of seven bases that is seen is too little.
	await opensRod(page, "47-50, 53-55");
	expect(await where(page)).toBe("seen");
	for (let i = 0; i < 6; i++) await page.keyboard.press("Alt+ArrowLeft");
	await expect.poll(() => where(page)).toBe("behind");
	// The button does what the key does.
	await goes.click();
	await expect(goes).toHaveCount(0);
	await still(page);
	expect(await where(page)).toBe("seen");
});

test("with less motion the model is there at once", async ({ browser }) => {
	const context = await browser.newContext({
		baseURL: DEV,
		viewport: { width: 1200, height: 812 },
		reducedMotion: "reduce",
	});
	const page = await context.newPage();
	await opens(page);
	const first = await still(page);
	// Every picture that is drawn on the way.
	const pictures = await model(page).evaluate(async (at) => {
		const press = async (key: string, altKey = false) => {
			at.dispatchEvent(
				new KeyboardEvent("keydown", { key, altKey, bubbles: true }),
			);
			await new Promise((done) => setTimeout(done));
		};
		const next = () => new Promise((done) => requestAnimationFrame(done));
		const canvas = at.querySelector("canvas");
		if (!canvas) throw new Error("there is no picture");
		for (let i = 0; i < 3; i++) await press("ArrowUp", true);
		await new Promise((done) => setTimeout(done, 300));
		await press("0");
		await press("0");
		const all = new Set<string>();
		for (let i = 0; i < 25; i++) {
			await next();
			all.add(canvas.toDataURL());
		}
		return all.size;
	});
	expect(pictures).toBeLessThanOrEqual(2);
	expect(differs(first, await still(page))).toBe(0);
	await context.close();
});

test("what the pointer lies on is told anew when the model moves under it, and no longer once keys are used", async ({
	page,
}) => {
	await opens(page);
	const at = await placeOf(page, 19);
	await page.mouse.move(at.x, at.y);
	await expect(readout(page)).toContainText("20 · Hairpin loop 1");
	// The wheel brings closer what is under the pointer.
	for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -60);
	await still(page);
	await expect(readout(page)).toContainText("20 · Hairpin loop 1");
	const closer = await still(page);
	for (let i = 0; i < 14; i++) await page.mouse.wheel(0, -60);
	const near = await still(page);
	expect(differs(closer, near)).toBeGreaterThan(1);
	await expect(readout(page)).toContainText("20 · Hairpin loop 1");
	// Under a pointer that lies still other bases come and go.
	const { x, y } = at;
	await page.mouse.wheel(0, 400);
	await page.mouse.wheel(0, 400);
	await page.mouse.wheel(0, 400);
	expect(differs(near, await still(page))).toBeGreaterThan(0.3);
	const told = async () => {
		await page.waitForTimeout(300);
		return readout(page).textContent();
	};
	const resting = await told();
	await page.mouse.move(x + 1, y);
	await page.mouse.move(x, y);
	expect(await told()).toBe(resting);
	// After a hand has turned it and lies still for a while before it lets go.
	await page.keyboard.press("0");
	await still(page);
	const others = new Set<string | null>();
	for (const [right, down] of [
		[60, 25],
		[-50, 40],
		[35, -60],
		[-20, -45],
	]) {
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + right, y + down, { steps: 4 });
		await page.waitForTimeout(200);
		await page.mouse.up();
		const after = await told();
		await page.mouse.move(x + right + 1, y + down);
		await page.mouse.move(x + right, y + down);
		expect(await told()).toBe(after);
		others.add(after);
	}
	expect(others.size).toBeGreaterThan(1);
	await model(page).focus();
	await page.keyboard.press("0");
	await page.keyboard.press("0");
	await still(page);
	await page.mouse.move(at.x + 1, at.y);
	await page.mouse.move(at.x, at.y);
	await expect(readout(page)).toContainText("20 · Hairpin loop 1");
	await page.keyboard.press("Alt+ArrowLeft");
	await expect(page.locator("[data-slot=pointed]")).toHaveCount(0);
	await expect(readout(page)).toContainText("A1 · paired with U72");
});

test("a hand that trembles still clicks, two fingers bring it closer, and ⌘ with a double click adds", async ({
	page,
}) => {
	await opens(page);
	const at = await placeOf(page, 19);
	await page.mouse.move(at.x, at.y);
	await page.mouse.down();
	await page.mouse.move(at.x + 2, at.y + 1);
	await page.mouse.up();
	await expect(selection(page)).toHaveText("A20 of RNA-001");
	await drawing(page).getByText("Stem 3", { exact: true }).click();
	await expect(selection(page)).toContainText("Stem 3 of RNA-001");
	await page.keyboard.down(MOD);
	await page.mouse.dblclick(at.x, at.y);
	await page.keyboard.up(MOD);
	await expect(selection(page)).toContainText(
		"26 nt of RNA-001: 16–25, 34–41 and 53–60",
	);
	await expect(said(page)).toContainText("26 nt of RNA-001");
	await model(page).evaluate((surface, { x, y }) => {
		for (const [type, scale] of [
			["gesturestart", 1],
			["gesturechange", 1.2],
			["gesturechange", 1.6],
		] as const)
			surface.dispatchEvent(
				Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
					scale,
					clientX: x,
					clientY: y,
				}),
			);
	}, at);
	await model(page).focus();
	await page.keyboard.press("+");
	// What lies nearer than the middle of the model is somewhat larger.
	await expect(said(page)).toHaveText(
		/^(19\d|20\d) % of its size in full view$/,
	);
});

test("the stem that the pointer is on in the drawing is marked in the model", async ({
	page,
}) => {
	await opens(page);
	const before = await still(page);
	await drawing(page).getByText("Stem 3", { exact: true }).hover();
	await expect(readout(page)).toContainText("Stem 3");
	await expect
		.poll(async () => differs(before, await picture(page)))
		.toBeGreaterThan(0.05);
});

test("the wheel cannot lose the model, and a pick with the pointer does not move it", async ({
	page,
}) => {
	await opens(page);
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	/** How much of the pane is not empty ground, of its 2304 parts. */
	const shown = (small: readonly number[]) => {
		const parts = Array.from({ length: small.length / 4 }, (_, i) =>
			small.slice(4 * i, 4 * i + 3).join(),
		);
		const count = new Map<string, number>();
		for (const part of parts) count.set(part, (count.get(part) ?? 0) + 1);
		return parts.length - Math.max(...count.values());
	};
	const end = label(page, "3′");
	await model(page).focus();
	for (let i = 0; i < 4; i++) await page.keyboard.press("+");
	await still(page);
	// Once the pointer is used there is no ring that the words stand clear of.
	await drawing(page).getByText("Stem 2", { exact: true }).click();
	await page.waitForTimeout(400);
	const before = await end.boundingBox();
	await drawing(page).getByText("Hairpin loop 2", { exact: true }).click();
	await page.waitForTimeout(400);
	expect(await end.boundingBox()).toEqual(before);
	// Far out, and in again where there is nothing: the middle of the pane stays on the model.
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 100);
	for (let time = 0; time < 3; time++) {
		await page.mouse.move(box.x + box.width - 30, box.y + 30);
		for (let i = 0; i < 30; i++) await page.mouse.wheel(0, -100);
		expect(shown(await still(page))).toBeGreaterThan(20);
		await page.mouse.move(box.x + 30, box.y + box.height - 30);
		for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 100);
	}
	expect(shown(await still(page))).toBeGreaterThan(20);
	// Nor can a hand that moves it, nor the keys.
	await page.mouse.move(box.x + 60, box.y + 60);
	await page.keyboard.down("Shift");
	for (let i = 0; i < 4; i++) {
		await page.mouse.move(box.x + 60, box.y + 60);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width - 40, box.y + box.height - 40, {
			steps: 3,
		});
		await page.mouse.up();
	}
	await page.keyboard.up("Shift");
	expect(shown(await still(page))).toBeGreaterThan(20);
	await model(page).focus();
	for (let i = 0; i < 40; i++)
		await page.keyboard.press("Alt+Shift+ArrowRight");
	expect(shown(await still(page))).toBeGreaterThan(20);
});

test("a drawing that the system does not give back is made anew, and is given up after the third time", async ({
	page,
}) => {
	await opens(page);
	await drawing(page).getByText("Stem 2", { exact: true }).click();
	await model(page).focus();
	await page.keyboard.press("Alt+ArrowUp");
	const before = await still(page);
	const canvas = model(page).locator("canvas");
	const takes = () =>
		canvas.evaluate(async (at: HTMLCanvasElement) => {
			at.dataset.taken = "yes";
			const lost = at.getContext("webgl2")?.getExtension("WEBGL_lose_context");
			Object.assign(window, { gives: () => lost?.restoreContext() });
			lost?.loseContext();
		});
	for (let i = 0; i < 2; i++) {
		await takes();
		await expect(model(page).locator("canvas[data-taken]")).toHaveCount(0);
		await expect(canvas).toHaveCount(1);
		await expect
			.poll(async () => differs(before, await picture(page)))
			.toBeLessThan(0.05);
	}
	await model(page).focus();
	await takes();
	// Whoever was in the picture goes on in the table, and hears why.
	await expect(table(page)).toBeFocused();
	await expect(said(page)).toHaveText("This window cannot draw in 3D any more");
	await expect(selection(page)).toContainText("Stem 2 of RNA-001");
	await page.evaluate(() =>
		(window as unknown as { gives: () => void }).gives(),
	);
	await page.waitForTimeout(400);
	await expect(table(page)).toBeFocused();
});

test("a view that is opened again draws on what the closed one had", async ({
	page,
}) => {
	await page.addInitScript(() => {
		const own = HTMLCanvasElement.prototype.getContext;
		const all: WebGL2RenderingContext[] = [];
		Object.assign(window, { drawings: all });
		HTMLCanvasElement.prototype.getContext = function (
			this: HTMLCanvasElement,
			...asked: unknown[]
		) {
			const context = (own as (...of: unknown[]) => unknown).apply(this, asked);
			if (asked[0] === "webgl2" && !all.includes(context as never))
				all.push(context as WebGL2RenderingContext);
			return context;
		} as typeof own;
		// A buffer that is deleted while no list of shapes is at hand keeps its room on the card.
		const deleted: boolean[] = [];
		const { deleteBuffer } = WebGL2RenderingContext.prototype;
		WebGL2RenderingContext.prototype.deleteBuffer = function (buffer) {
			deleted.push(this.getParameter(this.VERTEX_ARRAY_BINDING) !== null);
			deleteBuffer.call(this, buffer);
		};
		const heard = { count: 0 };
		for (const [name, way] of [
			["addEventListener", 1],
			["removeEventListener", -1],
		] as const) {
			const does = HTMLCanvasElement.prototype[name];
			HTMLCanvasElement.prototype[name] = function (
				this: HTMLCanvasElement,
				...asked: Parameters<typeof does>
			) {
				if (asked[0] === "webglcontextlost") heard.count += way;
				does.apply(this, asked);
			} as typeof does;
		}
		Object.assign(window, { deleted, heard });
	});
	await opens(page);
	for (let i = 0; i < 3; i++) {
		await button(page, "3D").click();
		await expect(model(page)).toHaveCount(0);
		await button(page, "3D").click();
		await expect(label(page, "5′")).toBeVisible();
	}
	const drawings = () =>
		page.evaluate(() =>
			(
				window as unknown as { drawings: WebGL2RenderingContext[] }
			).drawings.map((one) => one.isContextLost()),
		);
	expect(await drawings()).toEqual([false]);
	const [deleted, heard] = await page.evaluate(() => {
		const { deleted, heard } = window as unknown as {
			deleted: boolean[];
			heard: { count: number };
		};
		return [deleted, heard.count];
	});
	expect(deleted.length).toBeGreaterThanOrEqual(12);
	expect(deleted).not.toContain(false);
	// None of the closed views still waits for what becomes of it.
	expect(heard).toBe(1);
	// One that the system took while no view had it is not used again.
	await button(page, "3D").click();
	await expect(model(page)).toHaveCount(0);
	await page.evaluate(() =>
		(window as unknown as { drawings: WebGL2RenderingContext[] }).drawings[0]
			.getExtension("WEBGL_lose_context")
			?.loseContext(),
	);
	await button(page, "3D").click();
	await expect(label(page, "5′")).toBeVisible();
	expect(await drawings()).toEqual([true, false]);
});

test("another model of the same record is seen from the front, and shown as the last one was", async ({
	page,
}) => {
	await opens(page);
	await shows(page, "Ribbon", "Sticks");
	await model(page).focus();
	for (let i = 0; i < 9; i++) await page.keyboard.press("+");
	await still(page);
	await page.evaluate(() => {
		history.pushState(null, "", "/?structure=RNA-001&model=complex");
		dispatchEvent(new PopStateEvent("popstate"));
	});
	await expect(label(page, "Chain B 5′")).toBeVisible();
	await expect(button(page, "Shown as: Sticks")).toBeVisible();
	// Whoever was in the last one goes on in this one.
	await expect(model(page)).toBeFocused();
	await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toContainText("G2 · ");
	await page.keyboard.press("+");
	await expect(said(page)).toHaveText("125 % of its size in full view");
	await page.keyboard.press("0");
	// What was hidden in one model is no part of the next one.
	await page.getByRole("button", { name: /^Parts/ }).click();
	await page.getByRole("menuitemcheckbox", { name: "Chain A" }).click();
	await page.keyboard.press("Escape");
	await expect(label(page, "Chain B 5′")).toBeVisible();
	await page.evaluate(() => {
		history.pushState(null, "", "/?structure=RNA-001&model");
		dispatchEvent(new PopStateEvent("popstate"));
	});
	await expect(label(page, "5′")).toBeVisible();
	await expect(label(page, "Chain")).toHaveCount(0);
	await expect(model(page)).not.toHaveAccessibleDescription(/Hidden/);
	await shows(page, "Sticks", "Table");
	await table(page).focus();
	await page.evaluate(() => {
		history.pushState(null, "", "/?structure=RNA-001&model=complex");
		dispatchEvent(new PopStateEvent("popstate"));
	});
	await expect(page.getByRole("button", { name: "Parts" })).toBeVisible();
	await expect(table(page)).toBeFocused();
	// In the drawing they stay there.
	await drawing(page).focus();
	await page.evaluate(() => {
		history.pushState(null, "", "/?structure=RNA-001&model");
		dispatchEvent(new PopStateEvent("popstate"));
	});
	await expect(page.getByRole("button", { name: "Parts" })).toHaveCount(0);
	await expect(drawing(page)).toBeFocused();
	await shows(page, "Table", "Sticks");
	// A view that is closed and opened again is as it was, too.
	await button(page, "3D").click();
	await button(page, "3D").click();
	await expect(button(page, "Shown as: Sticks")).toBeVisible();
});

test("the table opens where the person is, and not where they had gone before", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("5");
	await page.keyboard.press("Enter");
	await expect(model(page)).toBeFocused();
	await page.keyboard.press("End");
	await expect(readout(page)).toContainText("U72 · ");
	await shows(page, "Ribbon", "Table");
	const last = table(page).locator("[role=row][data-position='72']");
	await expect(last).toBeInViewport();
	// What is asked for by name is in sight then, also where the cursor was on it all the time.
	await table(page).evaluate((at) => at.scrollTo(0, 0));
	await expect(last).toHaveCount(0);
	await table(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.press(`${MOD}+a`);
	await page.keyboard.type("72");
	await page.keyboard.press("Enter");
	await expect(last).toBeInViewport();
	// T in the drawing leads the table to what is selected too, and not to where the cursor is.
	await page.keyboard.press("g");
	await page.keyboard.press(`${MOD}+a`);
	await page.keyboard.type("Stem 2");
	await page.keyboard.press("Enter");
	await page.keyboard.press("End");
	await expect(last).toBeInViewport();
	await drawing(page).focus();
	await page.keyboard.press("t");
	await expect(
		table(page).locator("[role=row][data-position='10']"),
	).toBeInViewport();
});

test("a turn leaves the model as large as it was", async ({ page }) => {
	await page.goto("/?structure=rod&model");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await expect(inModel(page).locator("[data-label]").first()).toBeVisible();
	await model(page).focus();
	const ring = inModel(page).locator("[data-slot=drawing-cursor]");
	const wide = async () => {
		await still(page);
		return (await ring.boundingBox())?.width ?? 0;
	};
	const before = await wide();
	// Seen from its end the rod is much narrower, and there would be room for a larger one. The ring is as large as a base is.
	for (let i = 0; i < 6; i++) await page.keyboard.press("Alt+ArrowLeft");
	const after = await wide();
	expect(after).toBeGreaterThan(0);
	expect(Math.max(after / before, before / after)).toBeLessThan(1.15);
});

test("the picture is no larger than the card can hold", async ({ page }) => {
	await page.addInitScript(() => {
		const { getParameter } = WebGL2RenderingContext.prototype;
		WebGL2RenderingContext.prototype.getParameter = function (name) {
			return name === this.MAX_TEXTURE_SIZE
				? 300
				: getParameter.call(this, name);
		};
	});
	await opens(page);
	const size = await model(page)
		.locator("canvas")
		.evaluate((at: HTMLCanvasElement) => [at.width, at.height]);
	expect(Math.max(...size)).toBeLessThanOrEqual(300);
	expect(Math.max(...size)).toBeGreaterThan(250);
});

test("where one view is left it is the one that the person is in", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	await page.setViewportSize({ width: 560, height: 812 });
	await expect(drawing(page)).toHaveCount(0);
	await expect(model(page)).toBeFocused();
	await page.setViewportSize({ width: 1200, height: 812 });
	await expect(drawing(page)).toBeVisible();
	const [left, right] = [
		await drawing(page).boundingBox(),
		await model(page).boundingBox(),
	];
	expect(left?.x).toBeLessThan(right?.x ?? 0);
	await drawing(page).focus();
	await page.setViewportSize({ width: 560, height: 812 });
	await expect(model(page)).toHaveCount(0);
	await expect(drawing(page)).toBeFocused();
});

test("a model of very many atoms is not drawn atom by atom", async ({
	page,
}) => {
	test.slow();
	await page.goto("/?structure=huge&model");
	await expect(model(page)).toBeVisible({ timeout: 60_000 });
	await button(page, "Shown as: Ribbon").click();
	await expect(
		page.getByRole("menuitemradio", { name: /^Sticks/ }),
	).toHaveAttribute("aria-disabled", "true");
	await expect(page.getByRole("menu")).toContainText(
		"This model has too many atoms to show each of them",
	);
});

test("what is said later is not taken back by what was still to be said", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	// The second key is said when the keys rest, and a word about another key comes first.
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press(`${MOD}+z`);
	const none = "There is no earlier selection to bring back";
	await expect(said(page)).toHaveText(none);
	await page.waitForTimeout(600);
	await expect(said(page)).toHaveText(none);
	// The next one is said as ever.
	await page.keyboard.press("ArrowRight");
	await expect(said(page)).toHaveText(/^C4 · /);
});

test("the one copy that the person is on has the line of the selection, and the other a thin one", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.press(`${MOD}+a`);
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
		await expect(model(page)).toBeFocused();
	};
	/** How bright its words are: those of what is selected in the other copy stand back. */
	const heavy = (text: string) =>
		label(page, text).evaluateAll((all) =>
			all.map((one) => getComputedStyle(one).fill),
		);
	/** So many pixels of the bright line there are round this word in each copy. */
	const lines = async (text: string) => {
		await still(page);
		const boxes = await label(page, text).evaluateAll((all) =>
			all.map((one) => {
				const { x, y, width, height } = one.getBoundingClientRect();
				return [x + width / 2, y + height / 2];
			}),
		);
		return model(page)
			.locator("canvas")
			.evaluate((at: HTMLCanvasElement, boxes) => {
				const box = at.getBoundingClientRect();
				const whole = document.createElement("canvas");
				[whole.width, whole.height] = [box.width, box.height];
				const on = whole.getContext("2d", { willReadFrequently: true });
				on?.drawImage(at, 0, 0, box.width, box.height);
				return boxes.map(([x, y]) => {
					const all =
						on?.getImageData(x - box.x - 50, y - box.y - 50, 100, 100).data ??
						[];
					let bright = 0;
					for (let i = 0; i < all.length; i += 4)
						if (Math.min(all[i], all[i + 1], all[i + 2]) > 215) bright++;
					return bright;
				});
			}, boxes);
	};
	/** The colour of the tick of the same base in the rows of each copy, which are far from each other. */
	const ticks = async () => {
		await shows(page, "Ribbon", "Table");
		const all: string[] = [];
		for (const row of [32, 72 + 32]) {
			await table(page).evaluate((at, top) => {
				at.scrollTop = top;
			}, row * 28);
			const tick = table(page).locator(
				`[aria-rowindex="${row + 2}"][data-position="33"] [data-box] > span`,
			);
			await expect(tick).toHaveText("✓");
			all.push(await tick.evaluate((one) => getComputedStyle(one).color));
		}
		await shows(page, "Table", "Ribbon");
		// The view takes the focus a moment after the menu has gone, and would take it from "Go to".
		await expect(model(page)).toBeFocused();
		return all;
	};
	await goes("A:130-135");
	// The picture can come a little after the words that stand on it.
	await expect.poll(async () => (await lines("C35"))[0]).toBeGreaterThan(30);
	const [a, b] = await lines("C35");
	expect(b).toBeLessThan(a / 5);
	const inA = await heavy("C35");
	expect(new Set(inA).size).toBe(2);
	const ticksInA = await ticks();
	expect(new Set(ticksInA).size).toBe(2);
	await goes("B:130-135");
	await expect.poll(async () => (await lines("C35"))[1]).toBeGreaterThan(30);
	const [c, d] = await lines("C35");
	expect(c).toBeLessThan(d / 5);
	expect(await heavy("C35")).toEqual([...inA].reverse());
	expect(await ticks()).toEqual([...ticksInA].reverse());
	// Chosen in the drawing, which is of both, it is the same in both.
	await drawing(page).getByText("Hairpin loop 2", { exact: true }).click();
	await still(page);
	expect(new Set(await heavy("U41")).size).toBeLessThanOrEqual(1);
	await expect(page.locator("[data-slot=copies]")).toHaveText(
		"in chains A and B",
	);
	// Two chains at once are refused, with the reason.
	await page.keyboard.press("Escape");
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("A:130-135, B:145");
	await page.keyboard.press("Enter");
	await expect(
		page.getByText("These are in chains A and B: go to one chain at a time"),
	).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(selection(page)).not.toContainText("nt of");
});

test("all of the model in view, one press comes closer to what is selected, and close up it is said which copy this is", async ({
	page,
}) => {
	await opens(page, "complex");
	const pane = inModel(page);
	const closer = pane.getByRole("button", { name: "Go to selection" });
	await expect(closer).toHaveCount(0);
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("A:130-135");
	await page.keyboard.press("Enter");
	const before = await still(page);
	await closer.click();
	await expect(said(page)).toHaveText("Closer to the selection in chain A");
	expect(differs(before, await still(page))).toBeGreaterThan(0.3);
	await expect(closer).toHaveCount(0);
	await expect(pane.getByRole("button", { name: /Go to chain/ })).toHaveText(
		"Go to chain B",
	);
	await expect(model(page)).toBeFocused();
	// Without a selection there is no such button, and the corner says it.
	await page.keyboard.press("Escape");
	for (let i = 0; i < 4; i++) await page.keyboard.press("+");
	await still(page);
	// Its name in the model says it, or else the corner.
	await expect
		.poll(
			async () =>
				(await label(page, /^Chain A/).count()) +
				(await pane.locator("[data-slot=here]").count()),
		)
		.toBe(1);
	await page.keyboard.press("0");
	await expect(pane.locator("[data-slot=here]")).toHaveCount(0);
	// T goes to the base that the person is on.
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText(/ [ACGU]\d+( is in view)? in chain A$/);
});

test("a word in the model tells what it is for while the pointer is on it", async ({
	page,
}) => {
	await opens(page, "complex");
	const points = async (text: string) => {
		await still(page);
		const box = await label(page, text).first().boundingBox();
		if (!box) throw new Error(`${text} is not there`);
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	};
	await points("17–19 missing");
	await expect(readout(page)).toHaveText(
		"Not in chain A: 17–19 (would be 117–119)",
	);
	await points("Chain A 5′");
	await expect(readout(page)).toHaveText("Chain A · 69 of 72 nt of RNA-001");
	await points("Chain P");
	await expect(readout(page)).toHaveText("Chain P is protein, 10 residues");
	// And then what is under the pointer again.
	await page.mouse.move(5, 5);
	await expect(readout(page)).toHaveText("");
});

test("the table is as wide as its pane, whatever room that has", async ({
	page,
}) => {
	await opens(page, "bound");
	await button(page, "Shown as: Ribbon").click();
	await page.getByRole("menuitemradio", { name: "Table" }).click();
	await expect(table(page)).toBeVisible();
	const cut: string[] = [];
	for (let width = 700; width <= 1500; width += 20) {
		await page.setViewportSize({ width, height: 812 });
		await page.waitForTimeout(30);
		const over = await table(page).evaluate(
			(one) => one.scrollWidth - one.clientWidth,
		);
		if (over > 0) cut.push(`${width}: ${over}`);
	}
	expect(cut).toEqual([]);
});

test("the table says what its distances are, and opens round the base that the person is on", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("B:130-135");
	await page.keyboard.press("Enter");
	await button(page, "Shown as: Ribbon").click();
	await page.getByRole("menuitemradio", { name: "Table" }).click();
	const row = table(page).locator('[data-position="33"]').last();
	await expect(row).toBeVisible();
	const [inside, all] = [
		await row.boundingBox(),
		await table(page).boundingBox(),
	];
	if (!inside || !all) throw new Error("both are there");
	// Several rows on either side of it.
	expect(inside.y - all.y).toBeGreaterThan(3 * inside.height);
	expect(all.y + all.height - inside.y).toBeGreaterThan(4 * inside.height);
	const note = page.locator("[data-slot=table-note]");
	await expect(note).toHaveText(/^Partner: Å between base centres/);
	await page.setViewportSize({ width: 700, height: 732 });
	await expect(
		note.getByText("The line below tells the partner"),
	).toBeVisible();
});

test("no word is written over those in the corner, however the model is turned", async ({
	page,
}) => {
	await page.setViewportSize({ width: 760, height: 592 });
	await opens(page, "complex");
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("chain A");
	await page.keyboard.press("Enter");
	await expect(page.locator("[data-slot=corner]")).toContainText(
		"Not in chain A: 17–19 (would be 117–119)",
	);
	const over: string[] = [];
	for (let i = 0; i < 10; i++) {
		await page.keyboard.press("Alt+ArrowUp");
		await still(page);
		// The words find their places a moment after the model has come to rest.
		await page.waitForTimeout(300);
		const all = await inModel(page).evaluate((at) => {
			const corner = at
				.querySelector("[data-slot=corner]")
				?.getBoundingClientRect();
			if (!corner) return ["there is no corner"];
			return [...at.querySelectorAll("[data-label]")].flatMap((word) => {
				const box = word.getBoundingClientRect();
				return box.left < corner.right && box.bottom > corner.top + 2
					? [word.textContent ?? ""]
					: [];
			});
		});
		over.push(...all.map((word) => `${i}: ${word}`));
	}
	expect(over).toEqual([]);
});

const copies = (page: Page) => page.locator("[data-slot=copies]");
async function goesTo(page: Page, text: string) {
	await page.keyboard.press("g");
	await page.keyboard.press(`${MOD}+a`);
	await page.keyboard.type(text);
	await page.keyboard.press("Enter");
	await expect(page.getByRole("textbox", { name: "Go to" })).toHaveCount(0);
}

test("what comes back comes back in the copy that it was in", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	await goesTo(page, "A:130-135");
	await goesTo(page, "B:142-145");
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("6 nt of RNA-001 (30–35)");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await expect(readout(page)).toContainText("130–135 in chain A");
	await page.keyboard.press(`${MOD}+Shift+z`);
	await expect(selection(page)).toHaveText("4 nt of RNA-001 (42–45)");
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await button(page, "Select 30–35 again").click();
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await button(page, "Select 42–45 again").click();
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	// Nor does clearing it change where it was.
	await page.keyboard.press("Escape");
	await drawing(page).getByText("Stem 1", { exact: true }).click();
	await expect(copies(page)).toHaveText("in chains A and B");
	await page.keyboard.press(`${MOD}+z`);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("4 nt of RNA-001 (42–45)");
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
});

test("what is added in the other copy leaves the first where it was: it is a selection of both", async ({
	page,
}) => {
	await opens(page, "complex");
	const residues = residuesOf(complexOf(RECORDS["RNA-001"]).model);
	/** The residue for a position in the first copy, which lacks three of them, and in the second. */
	const inA = (position: number) =>
		position < 17 ? position - 1 : position - 4;
	const inB = (position: number) => 69 + position - 1;
	expect(residues[inA(45)].number).toBe("145");
	expect(residues[inB(45)].number).toBe("145");
	const clicks = async (residue: number, key?: string) => {
		const at = await placeOf(page, residue, "complex");
		if (key) await page.keyboard.down(key);
		await page.mouse.click(at.x, at.y);
		if (key) await page.keyboard.up(key);
	};
	await clicks(inB(21));
	await expect(selection(page)).toHaveText("A21 of RNA-001");
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await clicks(inB(45), MOD);
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await clicks(inA(47), MOD);
	await expect(selection(page)).toHaveText("3 nt of RNA-001: 21, 45 and 47");
	await expect(copies(page)).toHaveText("in chains A and B");
	// So it is with a name in the model: that of the end of the other copy.
	await clicks(inB(45));
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	const end = await label(page, "3′").first().boundingBox();
	if (!end) throw new Error("the end has its name");
	await page.keyboard.down(MOD);
	await page.mouse.click(end.x + end.width / 2, end.y + end.height / 2);
	await page.keyboard.up(MOD);
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 45 and 72");
	await expect(copies(page)).toHaveText("45 in chain B, 72 in chain A");
	// One that is taken alone is of its own copy again.
	await clicks(inA(47));
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	// So it is where a row of the other copy is ticked.
	await shows(page, "Ribbon", "Table");
	await goesTo(page, "B:101");
	await table(page).locator('[data-position="3"] [data-box]').first().click();
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 1 and 3");
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await table(page).evaluate((at) => {
		at.scrollTop = 0;
	});
	await table(page).locator('[aria-rowindex="6"] [data-box]').click();
	await expect(selection(page)).toHaveText("3 nt of RNA-001: 1, 3 and 5");
	await expect(copies(page)).toHaveText("in chains A and B");
});

test("a table is taken along from the table, of what is shown and without what the browser marks", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await opens(page, "complex");
	await shows(page, "Ribbon", "Table");
	const row = (index: number) =>
		table(page).locator(`[aria-rowindex="${index}"]`);
	await row(3).click();
	await row(6).click({ modifiers: ["Shift"] });
	await expect(selection(page)).toHaveText("4 nt of RNA-001 (2–5)");
	expect(await page.evaluate(() => `${getSelection()}`)).toBe("");
	const heads = async () => {
		await page.keyboard.press(`${MOD}+c`);
		await expect(said(page)).toHaveText("Table copied");
		const text = await page.evaluate(() => navigator.clipboard.readText());
		const [head, ...lines] = text.split("\n");
		expect(lines).toHaveLength(4);
		return head.split("\t").filter((one) => /^Number/.test(one));
	};
	expect(await heads()).toEqual(["Number in chain A", "Number in chain B"]);
	// What is hidden is not in it either.
	await button(page, "Parts").click();
	await page.getByRole("menuitemcheckbox", { name: /^Chain B/ }).click();
	await page.keyboard.press("Escape");
	await expect(button(page, "Parts · 1 hidden")).toBeFocused();
	await table(page).focus();
	expect(await heads()).toEqual(["Number in chain A"]);
	// From everywhere else it is the sequence.
	await drawing(page).focus();
	await page.keyboard.press(`${MOD}+c`);
	await expect(said(page)).toHaveText("Sequence copied");
});

test("close up every selected base has its name, and what is selected at the edge is a press away", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	await goesTo(page, "B:142-147");
	await expect(label(page, "C45")).toHaveCount(0);
	await page.keyboard.press("t");
	for (const text of ["U42", "A44", "C45", "G46", "A47"])
		await expect(label(page, text)).toHaveCount(1);
	const pill = inModel(page).getByRole("button", { name: /^Go to chain / });
	await expect(pill).toHaveText("Go to chain A");
	const edge = button(page, "Go to selection");
	await expect(edge).toHaveCount(0);
	// The next copy is a press away from a selection that is in the middle, and one that is at the edge comes there first.
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	const moves = async (part: number) => {
		await page.mouse.move(x, y);
		await page.keyboard.down("Shift");
		await page.mouse.down();
		await page.mouse.move(x + box.width * part, y, { steps: 6 });
		await page.mouse.up();
		await page.keyboard.up("Shift");
	};
	// Somewhat beside the middle is not the edge.
	await moves(0.15);
	await page.waitForTimeout(500);
	await expect(edge).toHaveCount(0);
	await moves(0.27);
	await expect(edge).toBeVisible();
	await expect(pill).toBeVisible();
	await edge.click();
	await expect(edge).toHaveCount(0);
	await expect(pill).toHaveText("Go to chain A");
	await expect(said(page)).toHaveText("Turned to the selection in chain B");
	// So does T, and only the next one leads on to the other copy.
	await moves(0.42);
	await expect(edge).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("t");
	await expect(edge).toHaveCount(0);
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await page.keyboard.press("t");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
});

test("close up a word stands beside what it names: a small molecule, and the line where bases are missing", async ({
	page,
}) => {
	await opens(page, "complex");
	const residues = residuesOf(complexOf(RECORDS["RNA-001"]).model);
	const ligand = residues.findIndex(({ name }) => name === "BNZ");
	const at = await placeOf(page, ligand, "complex");
	const boxOf = async (text: string) => {
		await expect(label(page, text)).toHaveCount(1);
		await still(page);
		// The names find their places a moment after the model has come to rest.
		await page.waitForTimeout(400);
		const box = await label(page, text).boundingBox();
		if (!box) throw new Error(`${text} is not there`);
		return box;
	};
	const isIn = (
		{ x, y }: { x: number; y: number },
		box: Awaited<ReturnType<typeof boxOf>>,
	) =>
		x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;
	// It is far larger than its name then, and stays under the pointer.
	await page.mouse.move(at.x, at.y);
	for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -120);
	expect(isIn(at, await boxOf("BNZ"))).toBe(false);
	await model(page).focus();
	await page.keyboard.press("0");
	await goesTo(page, "A:114-122");
	await page.keyboard.press("t");
	const words = await boxOf("17–19 missing");
	const line = await inModel(page)
		.locator("[data-slot=gap]")
		.first()
		.evaluate((it: SVGLineElement) => {
			const { x, y } =
				it.ownerSVGElement?.getBoundingClientRect() ??
				it.getBoundingClientRect();
			return Array.from({ length: 41 }, (_, i) => ({
				x:
					x +
					it.x1.baseVal.value +
					((it.x2.baseVal.value - it.x1.baseVal.value) * i) / 40,
				y:
					y +
					it.y1.baseVal.value +
					((it.y2.baseVal.value - it.y1.baseVal.value) * i) / 40,
			}));
		});
	expect(line.filter((one) => isIn(one, words))).toEqual([]);
});

test("the name of the base that the keyboard is on is pressed like any other", async ({
	page,
}) => {
	await opens(page, "complex");
	for (const [i, position] of [4, 7, 12, 22, 27, 33, 45, 60].entries()) {
		await model(page).focus();
		await goesTo(page, `B:${99 + position}`);
		await page.keyboard.press("Escape");
		if (i === 0) for (let k = 0; k < 7; k++) await page.keyboard.press("+");
		await page.keyboard.press("ArrowRight");
		await still(page);
		const base = `${RECORDS["RNA-001"].sequence[position - 1]}${position}`;
		await expect(readout(page)).toHaveText(new RegExp(`^${base} · `));
		const box = await label(page, new RegExp(`^${base}$`)).boundingBox();
		if (!box) throw new Error(`${base} has its name`);
		const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
		// A second press is for the name too, wherever it stands by then, and not for what lies under it.
		if (i % 2) await page.mouse.dblclick(x, y);
		else await page.mouse.click(x, y);
		await expect(selection(page)).toHaveText(
			`${RECORDS["RNA-001"].sequence[position - 1]}${position} of RNA-001`,
		);
	}
});

test("a model that comes later does not take the keyboard from where the person has gone on", async ({
	page,
}) => {
	await opens(page);
	const goesToPage = (query: string) =>
		page.evaluate((query) => {
			history.pushState(null, "", `/?structure=RNA-001${query}`);
			dispatchEvent(new PopStateEvent("popstate"));
		}, query);
	await model(page).focus();
	await goesToPage("");
	await expect(model(page)).toHaveCount(0);
	await drawing(page).focus();
	await page.keyboard.press("ArrowRight");
	await goesToPage("&model");
	await expect(model(page)).toBeVisible();
	await expect(label(page, "5′")).toBeVisible();
	await expect(drawing(page)).toBeFocused();
	// Also where they are at none of the views by then.
	await model(page).focus();
	await goesToPage("");
	await expect(model(page)).toHaveCount(0);
	const goTo = page.getByRole("button", { name: /^Go to/ });
	await goTo.focus();
	await goesToPage("&model");
	await expect(label(page, "5′")).toBeVisible();
	await expect(goTo).toBeFocused();
});

test("T in the drawing tells which copy came into view with it, at once and once", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	for (let i = 0; i < 9; i++) await page.keyboard.press("+");
	await drawing(page).focus();
	await page.keyboard.press("ArrowRight");
	await page.waitForTimeout(400);
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText(/^G2 is in view in chain [AB]$/);
	await page.waitForTimeout(400);
	await page.keyboard.press("ArrowRight");
	await expect(said(page)).toHaveText(/^G3 · /);
	await expect(said(page)).not.toContainText("is in view");
});

test("T says that it turned only where it did, also where all of the model has to be seen", async ({
	page,
}) => {
	test.slow();
	await page.goto("/?structure=huge&model");
	await expect(model(page)).toBeVisible({ timeout: 60_000 });
	await model(page).focus();
	await page.keyboard.press("+");
	await page.keyboard.press(`${MOD}+a`);
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText("Turned to the selection");
	const before = await still(page);
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText("The selection is in view");
	expect(differs(before, await still(page))).toBeLessThan(0.1);
	// It is all of the model that is seen, and the first press of 0 is one more than that.
	await page.keyboard.press("0");
	await expect(said(page)).toHaveText("All of it is in view, as at first");
});

test("a view that is closed on its way somewhere is there when it is opened again", async ({
	page,
}) => {
	await opens(page);
	await model(page).focus();
	for (let i = 0; i < 9; i++) await page.keyboard.press("+");
	await still(page);
	// At once, so that it cannot have come there before.
	await model(page).evaluate((it) => {
		it.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true }));
		for (const one of document.querySelectorAll("button"))
			if (one.textContent === "3D") one.click();
	});
	await expect(model(page)).toHaveCount(0);
	await button(page, "3D").click();
	await expect(model(page)).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("+");
	await expect(said(page)).toHaveText("125 % of its size in full view");
});

test("on a finer screen the model is drawn again with more points", async ({
	page,
}) => {
	// The browser of the tests changes its screen without telling the page: here it is told.
	await page.addInitScript(() => {
		const all: EventTarget[] = [];
		const asks = window.matchMedia.bind(window);
		window.matchMedia = (query) => {
			const list = asks(query);
			if (query.includes("resolution")) all.push(list);
			return list;
		};
		addEventListener("finer", () => {
			Object.defineProperty(window, "devicePixelRatio", { value: 2 });
			for (const one of all) one.dispatchEvent(new Event("change"));
		});
	});
	await opens(page);
	const wide = () =>
		model(page)
			.locator("canvas")
			.evaluate((at: HTMLCanvasElement) => at.width);
	const before = await wide();
	await page.evaluate(() => dispatchEvent(new Event("finer")));
	await expect.poll(wide).toBeGreaterThan(before * 1.3);
});

/** What stands beside the selection, and what the button in the model says of the copy that is seen. */
const pill = (page: Page) =>
	inModel(page).getByRole("button", { name: /^Go to chain / });

test("to look closer at one copy, or to walk to the other one, does not change what is selected", async ({
	page,
}) => {
	await opens(page, "complex");
	await drawing(page).getByText("Stem 3", { exact: true }).click();
	await expect(copies(page)).toHaveText("in chains A and B");
	await button(page, "Go to selection").click();
	const [, next] =
		/^Go to chain ([AB])$/.exec((await pill(page).textContent()) ?? "") ?? [];
	await expect(copies(page)).toHaveText("in chains A and B");
	await page.keyboard.press("t");
	await expect(pill(page)).toHaveText(
		`Go to chain ${next === "A" ? "B" : "A"}`,
	);
	await expect(copies(page)).toHaveText("in chains A and B");
	// Neither is it changed by what follows: back to all of it, and a step back and on.
	await page.keyboard.press("0");
	await page.keyboard.press("Escape");
	await page.keyboard.press(`${MOD}+z`);
	await expect(copies(page)).toHaveText("in chains A and B");
	// The button names the copy that one is on also while the other one is in the pane as well.
	await goesTo(page, "A:110-112");
	await page.keyboard.press("t");
	await expect(pill(page)).toHaveText("Go to chain B");
	// To be led to the other one and back is no step: one step back is to what was selected before.
	await pill(page).click();
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await model(page).focus();
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toContainText("Stem 3");
	await page.keyboard.press(`${MOD}+Shift+z`);
	await expect(selection(page)).toHaveText("3 nt of RNA-001 (10–12)");
	await goesTo(page, "A:110-112");
	await expect(pill(page)).toHaveText("Go to chain B");
	for (let i = 0; i < 5; i++) await page.keyboard.press("-");
	await expect(label(page, "G10")).toHaveCount(2);
	// What is in the pane is known a moment after the model stands still.
	await still(page);
	await page.waitForTimeout(400);
	await expect(pill(page)).toHaveText("Go to chain B");
	await page.keyboard.press("0");
	await expect(pill(page)).toHaveCount(0);
	// One that is meant in one copy stays there while the cursor walks on in the drawing, and in the rows of the other copy.
	await goesTo(page, "A:110-112");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await drawing(page).focus();
	await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toContainText("in chains A and B");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await shows(page, "Ribbon", "Table");
	await table(page).focus();
	for (let i = 0; i < 7; i++) await page.keyboard.press("PageDown");
	await expect(readout(page)).toContainText("in chain B");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	// What is selected there with a key is of that copy, and what is added there is of both.
	await page.keyboard.press("Space");
	await expect(said(page)).toHaveText("Selected in chains A and B");
	await expect(selection(page)).toHaveText("3 nt of RNA-001 (10–12)");
	await expect(copies(page)).toHaveText("in chains A and B");
	await page.keyboard.press(`${MOD}+z`);
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await page.keyboard.press(`${MOD}+Shift+z`);
	await expect(copies(page)).toHaveText("in chains A and B");
	await page.keyboard.press("Enter");
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
});

test("⌘ with a base that is selected in the other copy adds this one, and takes none out", async ({
	page,
}) => {
	await opens(page, "complex");
	const inA = (position: number) =>
		position < 17 ? position - 1 : position - 4;
	const at = await placeOf(page, inA(45), "complex");
	await model(page).focus();
	await goesTo(page, "B:142-147");
	await still(page);
	const clicks = async () => {
		await page.keyboard.down(MOD);
		await page.mouse.click(at.x, at.y);
		await page.keyboard.up(MOD);
	};
	await page.keyboard.press("0");
	await page.keyboard.press("0");
	await still(page);
	await clicks();
	await expect(readout(page)).toHaveText(/^C45 · .* · 145 in chain A$/);
	await expect(selection(page)).toHaveText("6 nt of RNA-001 (42–47)");
	await expect(copies(page)).toHaveText("in chains A and B");
	// It is a step of its own, back and on.
	await page.keyboard.press(`${MOD}+z`);
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await expect(selection(page)).toHaveText("6 nt of RNA-001 (42–47)");
	await expect(said(page)).toHaveText(/In chain B, also in chain A$/);
	await page.keyboard.press(`${MOD}+Shift+z`);
	await expect(copies(page)).toHaveText("in chains A and B");
	// It is selected here too now, and is taken out.
	await clicks();
	await expect(selection(page)).toHaveText("5 nt of RNA-001: 42–44 and 46–47");
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("6 nt of RNA-001 (42–47)");
	await expect(copies(page)).toHaveText("in chains A and B");
	await page.keyboard.press(`${MOD}+z`);
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await page.keyboard.press(`${MOD}+z`);
	await expect(copies(page)).toHaveCount(0);
	// So it is with the box of a row.
	await shows(page, "Ribbon", "Table");
	await goesTo(page, "B:101-103");
	await table(page).evaluate((it) => {
		it.scrollTop = 0;
	});
	const box = table(page).locator('[aria-rowindex="3"] [data-box]');
	await box.click();
	await expect(selection(page)).toHaveText("3 nt of RNA-001 (1–3)");
	await expect(copies(page)).toHaveText("in chains A and B");
	await box.click();
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 1 and 3");
});

test("close up the model turns about what the pointer came closer to, and what is not the record can be brought to the middle", async ({
	page,
}) => {
	await opens(page, "complex");
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	const residues = residuesOf(complexOf(RECORDS["RNA-001"]).model);
	const ion = residues.findIndex(({ name }) => name === "MG");
	const away = async () => {
		const word = await label(page, "MG").boundingBox();
		if (!word) return Number.POSITIVE_INFINITY;
		return Math.hypot(
			word.x + word.width / 2 - box.x - box.width / 2,
			word.y + word.height / 2 - box.y - box.height / 2,
		);
	};
	const turns = async (right: number) => {
		await page.mouse.move(box.x + 30, box.y + box.height - 60);
		await page.mouse.down();
		await page.mouse.move(box.x + 30 + right, box.y + box.height - 60, {
			steps: 5,
		});
		await page.mouse.up();
		await still(page);
	};
	const at = await placeOf(page, ion, "complex");
	await page.mouse.move(at.x, at.y);
	for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -120);
	await still(page);
	const before = await away();
	await turns(110);
	expect(await away()).toBeLessThan(before + 60);
	// From all of it, by its name.
	await model(page).focus();
	await page.keyboard.press("0");
	await still(page);
	const word = await label(page, "MG").boundingBox();
	if (!word) throw new Error("it has its name");
	await page.mouse.dblclick(word.x + word.width / 2, word.y + word.height / 2);
	await expect(readout(page)).toHaveText(/^MG 202 .* in the middle now$/);
	await still(page);
	expect(await away()).toBeLessThan(80);
	await expect(selection(page)).not.toContainText("nt of");
	await turns(110);
	expect(await away()).toBeLessThan(80);
	// After it was moved it is what lies in the middle then.
	await page.keyboard.press("0");
	await goesTo(page, "B:142-147");
	await page.keyboard.press("t");
	await still(page);
	await turns(60);
	await expect(pill(page)).toHaveText("Go to chain A");
});

test("a double click is one step, however long the system lets its two clicks be apart", async ({
	page,
}) => {
	await opens(page, "complex");
	const at = await placeOf(page, 45 - 4, "complex");
	const presses = async (clickCount: number) => {
		await page.mouse.down({ clickCount });
		await page.mouse.up({ clickCount });
	};
	const twice = async () => {
		await page.mouse.move(at.x, at.y);
		await presses(1);
		await expect(selection(page)).toHaveText("C45 of RNA-001");
		await page.waitForTimeout(800);
		await presses(2);
		await expect(selection(page)).toContainText("Hairpin loop 2");
	};
	await twice();
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).not.toContainText("nt of");
	// Two clicks that are none are two steps, also one soon after the other.
	await page.mouse.move(at.x, at.y);
	await presses(1);
	await expect(selection(page)).toHaveText("C45 of RNA-001");
	await drawing(page).getByText("Stem 3", { exact: true }).click();
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("C45 of RNA-001");
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).not.toContainText("nt of");
	// It leads back to what was there before it, and not to what was before that.
	await drawing(page).getByText("Stem 2", { exact: true }).click();
	await twice();
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toContainText("Stem 2");
	// A name that was pressed at the same place before has nothing to do with it.
	const name = await atRest(label(page, "Chain P"));
	const there = { x: name.x + 4, y: name.y + 6 };
	await page.mouse.click(there.x, there.y);
	await expect(selection(page)).toHaveText("Chain P");
	await page.keyboard.down("Shift");
	await page.mouse.move(at.x, at.y);
	await page.mouse.down();
	await page.mouse.move(there.x, there.y, { steps: 4 });
	await page.mouse.up();
	await page.keyboard.up("Shift");
	await still(page);
	Object.assign(at, there);
	await twice();
});

test("a key that adds or takes out a base keeps to the copy, or makes it both", async ({
	page,
}) => {
	await opens(page, "complex");
	await model(page).focus();
	await goesTo(page, "A:110-112");
	// In the drawing the cursor is on every copy, and back in the model still is.
	await drawing(page).focus();
	await page.keyboard.press("Home");
	for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toContainText("111 in chains A and B");
	await model(page).focus();
	await page.keyboard.press("Space");
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 10 and 12");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await shows(page, "Ribbon", "Table");
	await goesTo(page, "A:110-112");
	await table(page).focus();
	for (let i = 0; i < 7; i++) await page.keyboard.press("PageDown");
	for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowDown");
	await expect(readout(page)).toContainText("in chain B");
	await page.keyboard.press("Space");
	await expect(selection(page)).toContainText("4 nt of RNA-001");
	await expect(copies(page)).toHaveText("in chains A and B");
});

test("what is hidden is no copy that a selection is meant in, and what else is hidden changes nothing of that", async ({
	page,
}) => {
	await opens(page, "complex");
	const parts = page.getByRole("button", { name: /^Parts/ });
	const hides = async (name: RegExp) => {
		await parts.click();
		await page.getByRole("menuitemcheckbox", { name }).click();
		await page.keyboard.press("Escape");
		await expect(parts).toBeFocused();
	};
	await model(page).focus();
	await goesTo(page, "A:110-112");
	await drawing(page).focus();
	await page.keyboard.press("ArrowRight");
	await hides(/^MG/);
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	// A step back does not lead to a copy that is hidden.
	await model(page).focus();
	await goesTo(page, "B:130-133");
	await hides(/^Chain A/);
	// Also of the only one that is left it is said which it is: what is told of it is not told of the other.
	await expect(copies(page)).toHaveText("in chain B");
	await model(page).focus();
	await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toContainText("in chain B");
	await expect(inModel(page).locator("[data-slot=drawing-cursor]")).toHaveCount(
		1,
	);
	// What was meant in it comes back with it: to hide it was the last step.
	await page.keyboard.press(`${MOD}+z`);
	await expect(said(page)).toContainText("Chain A is shown again");
	await expect(selection(page)).toHaveText("4 nt of RNA-001 (30–33)");
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("3 nt of RNA-001 (10–12)");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	// The person stays on their copy where another is hidden that the selection was meant in.
	await goesTo(page, "A:110-112");
	await shows(page, "Ribbon", "Table");
	await table(page).focus();
	for (let i = 0; i < 7; i++) await page.keyboard.press("PageDown");
	await expect(readout(page)).toContainText("in chain B");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await shows(page, "Table", "Ribbon");
	await hides(/^Chain A/);
	await expect(copies(page)).toHaveText("in chain A (hidden), also in chain B");
	const isInB = async () => {
		await model(page).focus();
		await page.keyboard.press("ArrowLeft");
		await expect(readout(page)).toContainText("in chain B");
	};
	await isInB();
	// Shown again it is the one that was meant.
	await hides(/^Chain A/);
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await isInB();
});

test("a turn is about what one has gone to: with the keys, by moving the model, or with a double click", async ({
	page,
}) => {
	await opens(page, "complex");
	const pane = await model(page).boundingBox();
	if (!pane) throw new Error("there is no model");
	const middle = { x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 };
	const ring = inModel(page).locator("[data-slot=drawing-cursor]");
	const placeOfRing = async () => {
		const box = await ring.boundingBox();
		if (!box) return { x: Number.NaN, y: Number.NaN };
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	};
	const isIn = ({ x, y }: { x: number; y: number }) =>
		x > pane.x &&
		y > pane.y &&
		x < pane.x + pane.width &&
		y < pane.y + pane.height;
	await model(page).focus();
	await goesTo(page, "3");
	await page.keyboard.press("t");
	for (let i = 0; i < 7; i++) await page.keyboard.press("+");
	for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowRight");
	await still(page);
	for (let i = 0; i < 3; i++) {
		await page.keyboard.press("Alt+ArrowRight");
		await still(page);
		expect(isIn(await placeOfRing())).toBe(true);
	}
	// What was brought to the middle stays there while it is made larger, wherever the keyboard was.
	await page.keyboard.press("0");
	await still(page);
	const word = await label(page, "BNZ").boundingBox();
	if (!word) throw new Error("it has its name");
	await page.mouse.dblclick(word.x + word.width / 2, word.y + word.height / 2);
	await still(page);
	const far = async () => {
		const box = await label(page, "BNZ").boundingBox();
		if (!box) return Number.POSITIVE_INFINITY;
		return Math.hypot(
			box.x + box.width / 2 - middle.x,
			box.y + box.height / 2 - middle.y,
		);
	};
	// A double click came close already: twice as large its name still stands beside it.
	for (let i = 0; i < 2; i++) await page.keyboard.press("+");
	await still(page);
	expect(await far()).toBeLessThan(90);
});

for (const way of ["the pointer", "the keys"])
	test(`a model that was moved with ${way} turns about what is in the middle then`, async ({
		page,
	}) => {
		await opens(page, "complex");
		const pane = await model(page).boundingBox();
		if (!pane) throw new Error("there is no model");
		const middle = { x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 };
		// First it is about a base that is much nearer, or much farther away.
		const at = await placeOf(page, 23 - 4, "complex");
		await page.mouse.move(at.x, at.y);
		for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -120);
		await still(page);
		const name = label(page, "BNZ");
		const from = async () => {
			const box = await name.boundingBox();
			if (!box) return { x: Number.NaN, y: Number.NaN };
			return {
				x: box.x + box.width / 2 - middle.x,
				y: box.y + box.height / 2 - middle.y,
			};
		};
		const { x, y } = await from();
		if (way === "the pointer") {
			await page.mouse.move(middle.x + x, middle.y + y);
			await page.keyboard.down("Shift");
			await page.mouse.down();
			await page.mouse.move(middle.x, middle.y, { steps: 4 });
			await page.mouse.up();
			await page.keyboard.up("Shift");
		} else {
			await model(page).focus();
			for (let i = 0; i < Math.round(Math.abs(x) / 60); i++)
				await page.keyboard.press(
					x > 0 ? "Alt+Shift+ArrowLeft" : "Alt+Shift+ArrowRight",
				);
			for (let i = 0; i < Math.round(Math.abs(y) / 60); i++)
				await page.keyboard.press(
					y > 0 ? "Alt+Shift+ArrowUp" : "Alt+Shift+ArrowDown",
				);
		}
		await still(page);
		const before = await from();
		await model(page).focus();
		for (let i = 0; i < 4; i++) {
			await page.keyboard.press("Alt+ArrowRight");
			await still(page);
			const now = await from();
			expect(Math.hypot(now.x - before.x, now.y - before.y)).toBeLessThan(40);
		}
	});

test("no name lies under the buttons that turn the model, where it could not be pressed", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1200, height: 812 });
	await opens(page);
	await model(page).focus();
	await goesTo(page, "22");
	await page.keyboard.press("Escape");
	await page.keyboard.press("0");
	await still(page);
	const name = await label(page, "C22").boundingBox();
	if (!name) throw new Error("it has its name");
	const y = name.y + name.height / 2;
	const under = [0.2, 0.5, 0.8].map((part) => name.x + part * name.width);
	const presses = await page.evaluate(
		([y, ...under]) =>
			under.map((x) => !document.elementFromPoint(x, y)?.closest("button")),
		[y, ...under],
	);
	expect(presses).toEqual([true, true, true]);
});

/** How far the ring of the keyboard is outside of the pane, or nearer to its edge than this. */
async function ringOut(page: Page, edge = 20) {
	await still(page);
	const pane = await model(page).boundingBox();
	const ring = await inModel(page)
		.locator("[data-slot=drawing-cursor]")
		.first()
		.boundingBox();
	if (!pane || !ring) throw new Error("there is no ring");
	const [x, y] = [ring.x + ring.width / 2, ring.y + ring.height / 2];
	return Math.max(
		pane.x + edge - x,
		pane.y + edge - y,
		x - pane.x - pane.width + edge,
		y - pane.y - pane.height + edge,
		0,
	);
}

test("the base that the keyboard is on stays in the pane when the model is turned, however the person came close to it", async ({
	page,
}) => {
	// One after the other the same way: a base that is not kept goes out of it.
	const turns = async () => {
		for (let i = 0; i < 4; i++) {
			await page.keyboard.press("Alt+ArrowRight");
			expect(await ringOut(page), `${i}`).toBe(0);
		}
	};
	// All is in view while the person walks, and then they come closer.
	await opens(page);
	await model(page).focus();
	await page.keyboard.press("Home");
	for (let i = 0; i < 44; i++) await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toContainText("45 · ");
	for (let i = 0; i < 8; i++) await page.keyboard.press("+");
	await turns();
	// The view is closed there and opened again.
	await goesTo(page, "3");
	await page.keyboard.press("t");
	for (let i = 0; i < 7; i++) await page.keyboard.press("+");
	for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowRight");
	await button(page, "3D").click();
	await expect(model(page)).toHaveCount(0);
	await button(page, "3D").click();
	await model(page).focus();
	await turns();
	// In the table they go on, and come back to the picture.
	await shows(page, "Ribbon", "Table");
	await table(page).focus();
	for (let i = 0; i < 3; i++) await page.keyboard.press("PageDown");
	await page.keyboard.press("Tab");
	await button(page, "Shown as: Table").focus();
	await page.keyboard.press("Enter");
	await page.getByRole("menuitemradio", { name: "Ribbon" }).press("Enter");
	await expect(model(page)).toBeVisible();
	expect(await ringOut(page)).toBe(0);
});

test("with ⌘ a double click on what is selected already changes nothing, and is no step", async ({
	page,
}) => {
	await opens(page);
	await still(page);
	const twice = async () => {
		for (const clickCount of [1, 2]) {
			await page.mouse.down({ clickCount });
			await page.mouse.up({ clickCount });
			// So long that the names of what is selected now are there: at some of these one comes to where the pointer is.
			await page.waitForTimeout(120);
		}
	};
	for (const [position, name] of [
		[11, "Stem 2 of RNA-001: 10–15 and 26–31, 6 pairs"],
		[36, "Stem 3 of "],
		[44, "Hairpin loop 2 of RNA-001: 42–52, 11 nt"],
		[45, "Hairpin loop 2 of RNA-001: 42–52, 11 nt"],
		[51, "Hairpin loop 2 of RNA-001: 42–52, 11 nt"],
	] as const) {
		await drawing(page).getByText("Hairpin loop 1", { exact: true }).click();
		const at = await placeOf(page, position - 1);
		await page.mouse.move(at.x, at.y);
		await twice();
		await expect(selection(page), `${position}`).toContainText(name);
		await page.keyboard.down(MOD);
		await twice();
		await page.keyboard.up(MOD);
		await expect(selection(page), `${position}`).toContainText(name);
		await page.keyboard.press(`${MOD}+z`);
		await expect(selection(page), `${position}`).toContainText(
			"Hairpin loop 1",
		);
	}
});

test("a double click on a part of one base that is selected is no step", async ({
	page,
}) => {
	await page.goto("/?structure=one&model");
	const base = page.locator('circle[data-position="1"]');
	await expect(model(page)).toBeVisible();
	// In the drawing: in the model its name comes to where the pointer is.
	for (let i = 0; i < 3; i++) {
		await base.dblclick();
		await expect(selection(page)).toContainText("Unpaired of One");
		await page.waitForTimeout(600);
	}
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).not.toContainText("of One");
});

test("what the pointer came to after the table stays there when the first key comes", async ({
	page,
}) => {
	for (const by of ["click", "wheel"]) {
		await opens(page, "complex");
		await shows(page, "Ribbon", "Table");
		await shows(page, "Table", "Ribbon");
		await still(page);
		const name = await label(page, "BNZ").boundingBox();
		if (!name) throw new Error("it has its name");
		if (by === "click") await page.mouse.dblclick(name.x + 4, name.y + 6);
		else {
			await page.mouse.move(name.x + 4, name.y + 6);
			for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -60);
		}
		await still(page);
		await page.waitForTimeout(250);
		const before = await label(page, "BNZ").boundingBox();
		await model(page).focus();
		await page.keyboard.press("Alt+ArrowRight");
		await page.keyboard.press("Alt+ArrowLeft");
		await still(page);
		await page.waitForTimeout(250);
		const after = await label(page, "BNZ").boundingBox();
		if (!before || !after) throw new Error(`${by}: it is out of the pane`);
		expect(Math.hypot(after.x - before.x, after.y - before.y), by).toBeLessThan(
			30,
		);
	}
});

test("that something is shown again is said only as long as it is", async ({
	page,
}) => {
	await opens(page, "complex");
	const parts = page.getByRole("button", { name: /^Parts/ });
	const chain = page.getByRole("menuitemcheckbox", { name: /^Chain A/ });
	const presses = async () => {
		await parts.click();
		await chain.click();
		await page.keyboard.press("Escape");
		await expect(parts).toBeFocused();
	};
	await presses();
	await goesTo(page, "A:110");
	await expect(readout(page)).toContainText("Chain A is shown again");
	await presses();
	await expect(readout(page)).not.toContainText("shown again");
});
