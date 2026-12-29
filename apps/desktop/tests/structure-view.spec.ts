// A record with its secondary structure, on the development page (docs/design/workspace-interaction.md, sections 1 and 13).
import { expect, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";

test.use({ baseURL: DEV, viewport: { width: 900, height: 640 } });

const drawing = (page: Page) =>
	page.getByRole("application", { name: /secondary structure$/ });
const base = (page: Page, position: number) =>
	drawing(page).locator(`circle[data-position="${position}"]`);
const readout = (page: Page) => page.locator("[data-slot=readout]");
const selection = (page: Page) => page.locator("[data-slot=selection]");
const outline = (page: Page) => page.locator("[data-slot=drawing-outline]");
const cursor = (page: Page) => page.locator("[data-slot=drawing-cursor]");
const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
const restore = (page: Page) =>
	page.getByRole("button", { name: /^Select .* again$/ });
const MOD = process.platform === "darwin" ? "Meta" : "Control";

async function opens(page: Page, record = "RNA-001") {
	await page.goto(`/?structure=${record}`);
	await expect(base(page, 1)).toBeVisible({ timeout: 30_000 });
}
const placeOf = async (page: Page, position: number) => {
	const box = await base(page, position).boundingBox();
	if (!box) throw new Error(`base ${position} is not drawn`);
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const widthOf = async (page: Page, position = 1) =>
	(await base(page, position).boundingBox())?.width ?? 0;

test.describe("with the pointer", () => {
	test.beforeEach(({ page }) => opens(page));

	test("a click takes the nearest base within 12 pixels, and nothing on empty ground", async ({
		page,
	}) => {
		await expect(selection(page)).toContainText("Click a base");
		await expect(readout(page)).toHaveText("21 base pairs in 3 stems");
		const { x, y } = await placeOf(page, 1);
		await page.mouse.click(x - 10, y + 4);
		await expect(selection(page)).toHaveText("1 nt of RNA-001 (1)");
		await page.mouse.click(x - 60, y - 60);
		await expect(selection(page)).toHaveText("1 nt of RNA-001 (1)");
	});

	test("Shift extends along the sequence, and Mod adds or takes out one base", async ({
		page,
	}) => {
		await base(page, 42).click();
		await base(page, 46).click({ modifiers: ["Shift"] });
		await expect(selection(page)).toHaveText("5 nt of RNA-001 (42–46)");
		await base(page, 44).click({ modifiers: [MOD] });
		await expect(selection(page)).toHaveText(
			"4 nt of RNA-001: 42–43 and 45–46",
		);
		await base(page, 10).click({ modifiers: [MOD] });
		await expect(selection(page)).toHaveText(
			"5 nt of RNA-001: 10, 42–43 and 45–46",
		);
	});

	test("a double click takes what is outlined under the pointer, and so does a click on a name", async ({
		page,
	}) => {
		await base(page, 3).hover();
		await expect(outline(page)).toHaveAttribute("data-name", "Stem 1");
		await expect(readout(page)).toHaveText(
			/^G3 · paired with C70 · Stem 1 · SHAPE /,
		);
		await expect(selection(page)).toContainText("Click a base");
		await base(page, 3).dblclick();
		await expect(selection(page)).toHaveText(
			"Stem 1 of RNA-001: 1–7 and 66–72, 7 pairs",
		);
		// Inside a loop, far from its bases.
		const [a, b] = [await placeOf(page, 43), await placeOf(page, 49)];
		await page.mouse.dblclick((a.x + b.x) / 2, (a.y + b.y) / 2);
		await expect(outline(page)).toHaveAttribute("data-name", "Hairpin loop 2");
		await expect(readout(page)).toHaveText("Hairpin loop 2 · 42–52 · 11 nt");
		await expect(selection(page)).toHaveText(
			"Hairpin loop 2 of RNA-001: 42–52, 11 nt",
		);
		const name = drawing(page).getByText("Stem 3", { exact: true });
		await name.hover();
		await expect(outline(page)).toHaveAttribute("data-name", "Stem 3");
		await name.click();
		await expect(selection(page)).toContainText("Stem 3 of RNA-001:");
	});

	test("with Mod a stem or a loop comes beside what is selected", async ({
		page,
	}) => {
		await base(page, 3).dblclick();
		await base(page, 50).dblclick({ modifiers: [MOD] });
		await expect(selection(page)).toHaveText(
			"25 nt of RNA-001: 1–7, 42–52 and 66–72",
		);
		await drawing(page)
			.getByText("Hairpin loop 1", { exact: true })
			.click({ modifiers: [MOD] });
		await expect(selection(page)).toContainText(
			"35 nt of RNA-001: 1–7, 16–25, 42–52 and 66–72",
		);
	});

	test("dragging moves the drawing and selects nothing, and less than 4 pixels are a click", async ({
		page,
	}) => {
		const { x, y } = await placeOf(page, 45);
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x - 80, y + 40, { steps: 4 });
		await page.mouse.up();
		const after = await placeOf(page, 45);
		expect(after.x).toBeCloseTo(x - 80, 0);
		expect(after.y).toBeCloseTo(y + 40, 0);
		await expect(selection(page)).toContainText("Click a base");
		await page.mouse.down();
		await page.mouse.move(after.x + 2, after.y + 2);
		await page.mouse.up();
		await expect(selection(page)).toHaveText("1 nt of RNA-001 (45)");
		expect((await placeOf(page, 45)).x).toBeCloseTo(after.x, 0);
		await button(page, "Fit").click();
		await expect
			.poll(async () => Math.round((await placeOf(page, 45)).x - x))
			.toBe(0);
	});

	test("the drawing never leaves the pane altogether", async ({ page }) => {
		const { x, y } = await placeOf(page, 45);
		for (let i = 0; i < 4; i++) {
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x + 800, y, { steps: 2 });
			await page.mouse.up();
		}
		await expect(drawing(page).locator("circle").first()).toBeInViewport();
	});

	test("Mod with the wheel zooms at the pointer; the wheel alone moves what is larger than the pane", async ({
		page,
	}) => {
		const at = await placeOf(page, 45);
		const width = await widthOf(page);
		// A pointer is on a whole pixel.
		await page.mouse.move(Math.round(at.x), Math.round(at.y));
		await page.mouse.wheel(0, 50);
		expect((await placeOf(page, 45)).y).toBeCloseTo(at.y, 0);
		await expect(button(page, "Move the view left")).toHaveCount(0);
		await page.keyboard.down(MOD);
		for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -60);
		await page.keyboard.up(MOD);
		await expect.poll(() => widthOf(page)).toBeGreaterThan(width * 2);
		const zoomed = await placeOf(page, 45);
		expect(Math.abs(zoomed.x - at.x)).toBeLessThan(2);
		expect(Math.abs(zoomed.y - at.y)).toBeLessThan(2);
		await page.mouse.wheel(30, 50);
		await expect
			.poll(async () => Math.round((await placeOf(page, 45)).y - zoomed.y))
			.toBe(-50);
		expect((await placeOf(page, 45)).x).toBeCloseTo(zoomed.x - 30, 0);
	});

	test("the wheel alone says how to zoom while all of it is in sight", async ({
		page,
	}) => {
		const { x, y } = await placeOf(page, 45);
		await page.mouse.move(x, y);
		await page.mouse.wheel(0, 40);
		await expect(readout(page)).toHaveText(
			/^All of it is in sight\. A pinch, or (⌘|Ctrl) and the wheel, zooms$/,
		);
	});

	test("the buttons do all of it without dragging, and a selected base stays in sight", async ({
		page,
	}) => {
		await base(page, 1).click();
		const before = await placeOf(page, 1);
		const width = await widthOf(page);
		for (let i = 0; i < 3; i++) await button(page, "Zoom in").click();
		// The edge of a base stays 1 pixel wide.
		expect(await widthOf(page)).toBeCloseTo((width - 1) * 1.25 ** 3 + 1, 0);
		expect((await placeOf(page, 1)).x).toBeCloseTo(before.x, 0);
		await button(page, "Move the view right").click();
		expect((await placeOf(page, 1)).x).toBeCloseTo(before.x - 40, 0);
		await button(page, "Move the view down").click();
		expect((await placeOf(page, 1)).y).toBeCloseTo(before.y - 40, 0);
		await button(page, "Fit").click();
		expect(await widthOf(page)).toBeCloseTo(width, 0);
		await expect(button(page, "Move the view right")).toHaveCount(0);
	});
});

/** The keyboard goes somewhere else on the page. */
const leaves = (page: Page) =>
	page.evaluate(() => (document.activeElement as HTMLElement).blur());

test.describe("with the keyboard", () => {
	test.beforeEach(async ({ page }) => {
		await opens(page);
		await drawing(page).focus();
	});

	test("the keys are told while it is in use, and ? shows every one", async ({
		page,
	}) => {
		// At a button of the view one still sees where one is, and beyond it no more.
		await page.keyboard.press("Shift+Tab");
		await expect(drawing(page)).not.toBeFocused();
		await expect(cursor(page)).toBeVisible();
		await leaves(page);
		await expect(cursor(page)).toHaveCount(0);
		await expect(selection(page)).toContainText("Click a base");
		await drawing(page).focus();
		await expect(cursor(page)).toBeVisible();
		await expect(readout(page)).toContainText("A1 · paired with U72");
		await page.keyboard.press("ArrowRight");
		await expect(readout(page)).toContainText("G2 · paired with C71");
		await expect(selection(page)).toHaveText(/^Arrows move · .* every key$/);
		const keys = page.getByRole("dialog", { name: "Keys" });
		await page.keyboard.press("?");
		await expect(keys).toContainText("Add this base, or take it out");
		await expect(keys).toContainText("Double click");
		// Its keys are not the drawing's.
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Escape");
		await expect(keys).toHaveCount(0);
		await expect(drawing(page)).toBeFocused();
		await expect(readout(page)).toContainText("G2 · paired with C71");
		await base(page, 5).click();
		await expect(cursor(page)).toHaveCount(0);
		// For the pointer there is a button.
		await button(page, "Keys").click();
		await expect(keys).toBeVisible();
		await page.keyboard.press("?");
		await expect(keys).toHaveCount(0);
		await expect(button(page, "Keys")).toBeFocused();
	});

	test("what was put together is not lost with one key", async ({ page }) => {
		await page.keyboard.press("s");
		for (let i = 0; i < 3; i++) await page.keyboard.press("n");
		await page.keyboard.press("Space");
		const built = "15 nt of RNA-001: 1–7, 16 and 66–72";
		await expect(selection(page)).toHaveText(built);
		// Shift begins another run, and goes on with it.
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Shift+ArrowRight");
		await page.keyboard.press("Shift+ArrowRight");
		await expect(selection(page)).toHaveText("3 nt of RNA-001 (18–20)");
		// Whoever sees that clears it, perhaps.
		await page.keyboard.press("Escape");
		await expect(selection(page)).toHaveText("Cleared");
		// First what went last, then the one before it, and the button says what that is.
		await expect(restore(page)).toHaveText("Select 18–20 again");
		await restore(page).click();
		await expect(selection(page)).toHaveText("3 nt of RNA-001 (18–20)");
		await expect(restore(page)).toHaveText("Select 15 nt again");
		await restore(page).hover();
		await expect(page.getByRole("tooltip")).toHaveText(
			"Select again brings back 1–7, 16 and 66–72",
		);
		await restore(page).click();
		await expect(selection(page)).toHaveText(built);
		// And round again: what was put aside for it is behind the others.
		await expect(restore(page)).toHaveText("Select 18–20 again");
		// One base more or less is no loss, and neither is another stem than the one before.
		await page.keyboard.press("Space");
		await expect(selection(page)).toHaveText(
			"16 nt of RNA-001: 1–7, 16, 18 and 66–72",
		);
		await expect(restore(page)).toHaveText("Select 18–20 again");
		// All of it is one key, and what was there took more.
		await page.keyboard.press(`${MOD}+a`);
		await expect(restore(page)).toHaveText("Select 16 nt again");
		await page.keyboard.press("s");
		await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001");
		await expect(restore(page)).toHaveText("Select 16 nt again");
		// Pressed with a key, a second press of it does nothing in the drawing.
		await button(page, "Clear").focus();
		await page.keyboard.press("Space");
		await expect(drawing(page)).toBeFocused();
		await page.keyboard.press("Space");
		await expect(selection(page)).toHaveText("Cleared");
		// What was cleared comes back first, and then what it took the place of.
		await expect(restore(page)).toHaveText("Select Hairpin loop 1 again");
		await restore(page).click();
		await expect(restore(page)).toHaveText("Select 16 nt again");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Home");
		const adds = async (runs: number) => {
			for (let i = 0; i < runs; i++) {
				await page.keyboard.press("ArrowRight");
				await page.keyboard.press("ArrowRight");
				await page.keyboard.press("Space");
			}
		};
		await adds(3);
		await expect(selection(page)).toHaveText("3 nt of RNA-001: 3, 5 and 7");
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Enter");
		await adds(1);
		await expect(selection(page)).toHaveText("2 nt of RNA-001: 8 and 10");
		await expect(restore(page)).toHaveText("Select 3 nt again");
		await adds(1);
		await expect(selection(page)).toHaveText("3 nt of RNA-001: 8, 10 and 12");
		await expect(restore(page)).toHaveText("Select 3 nt again");
	});

	test("comes back to the cursor, also where the drawing was moved away from it", async ({
		page,
	}) => {
		for (let i = 0; i < 6; i++) await page.keyboard.press("+");
		for (let i = 0; i < 12; i++) await page.keyboard.press("Alt+ArrowUp");
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("no pane");
		// From a button of the view the drawing is found as it was left: it can have been moved with that button.
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await expect(drawing(page)).toBeFocused();
		expect((await placeOf(page, 1)).y).toBeGreaterThan(pane.y + pane.height);
		await leaves(page);
		await drawing(page).focus();
		await expect(cursor(page)).toBeVisible();
		// Clear of the buttons in the corner too.
		await expect
			.poll(async () => (await placeOf(page, 1)).y)
			.toBeLessThan(pane.y + pane.height - 40);
	});

	test("the buttons that move the view are out of the way of the keyboard, and there for the pointer", async ({
		page,
	}) => {
		const buttons = button(page, "Move the view left").locator("..");
		const isSeen = () =>
			buttons.evaluate((at) => Number(getComputedStyle(at).opacity));
		const { x, y } = await placeOf(page, 20);
		await page.mouse.move(x, y);
		for (let i = 0; i < 4; i++) await page.keyboard.press("+");
		// The pointer lies where it was, over the drawing.
		await expect.poll(isSeen).toBe(0);
		await page.mouse.move(x + 3, y);
		await expect.poll(isSeen).toBe(1);
		await page.keyboard.press("ArrowRight");
		await expect.poll(isSeen).toBe(0);
		// The keyboard can come to them too.
		await button(page, "Move the view left").focus();
		await expect.poll(isSeen).toBe(1);
	});

	test("zooming keeps the cursor where it is, also on the first base", async ({
		page,
	}) => {
		for (const form of ["Drawing", "Arc diagram"]) {
			if (form !== "Drawing") {
				await page.keyboard.press("0");
				await button(page, "Drawn as: Drawing").click();
				await page.getByRole("menuitemradio", { name: form }).click();
				await drawing(page).focus();
			}
			await page.keyboard.press("Home");
			const there = await placeOf(page, 1);
			for (let i = 0; i < 5; i++) await page.keyboard.press("+");
			const { x, y } = await placeOf(page, 1);
			expect(Math.abs(x - there.x), form).toBeLessThan(1);
			// The line of the arc diagram goes down while the arcs get higher.
			const down = y - there.y;
			if (form === "Drawing") expect(Math.abs(down)).toBeLessThan(1);
			else expect(down).toBeGreaterThan(-1);
		}
	});

	test("at a high zoom the bases that come next are in sight", async ({
		page,
	}) => {
		for (let i = 0; i < 12; i++) await page.keyboard.press("+");
		const pane = await drawing(page).boundingBox();
		if (!pane) throw new Error("no pane");
		const isIn = async (position: number) => {
			const { x, y } = await placeOf(page, position);
			return (
				x > pane.x &&
				x < pane.x + pane.width &&
				y > pane.y &&
				y < pane.y + pane.height
			);
		};
		for (let at = 2; at < 24; at++) {
			await page.keyboard.press("ArrowRight");
			await expect(readout(page)).toContainText(`${at} · `);
			expect(await isIn(at + 1), `the base after ${at}`).toBe(true);
		}
	});

	test("a selected base under the cursor does not look like the cursor alone", async ({
		page,
	}) => {
		const wide = async () => (await cursor(page).boundingBox())?.width ?? 0;
		await page.keyboard.press("ArrowRight");
		const alone = await wide();
		await page.keyboard.press("Space");
		await expect(page.locator("[data-slot=drawing-selection]")).toHaveCount(1);
		expect(await wide()).toBeGreaterThan(alone + 6);
	});

	test("a key that is held adds a base once, and the keys that act on the whole show no cursor", async ({
		page,
	}) => {
		// An odd number of repeats would come to the same if each of them counted.
		await page.keyboard.down("Space");
		await page.keyboard.down("Space");
		await page.keyboard.up("Space");
		await expect(selection(page)).toHaveText("1 nt of RNA-001 (1)");
		await page.keyboard.press("Shift+S");
		await expect(selection(page)).toContainText("Stem 1 of RNA-001");
		await expect(cursor(page)).toBeVisible();
		await page.keyboard.press("g");
		await expect(cursor(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await base(page, 20).click();
		await expect(cursor(page)).toHaveCount(0);
		await page.keyboard.press(`${MOD}+a`);
		await expect(selection(page)).toHaveText("72 nt of RNA-001 (1–72)");
		expect(await cursor(page).count()).toBe(0);
	});

	test("moves, selects, extends and clears, and what was cleared can come back", async ({
		page,
	}) => {
		await page.keyboard.press("PageDown");
		await expect(readout(page)).toContainText("C11 · paired with G30");
		await page.keyboard.press("Enter");
		await expect(selection(page)).toHaveText("1 nt of RNA-001 (11)");
		for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
		await expect(selection(page)).toHaveText("4 nt of RNA-001 (11–14)");
		await page.keyboard.press("ArrowDown");
		await expect(readout(page)).toContainText("G27 · paired with C14");
		await page.keyboard.press("Space");
		await expect(selection(page)).toHaveText("5 nt of RNA-001: 11–14 and 27");
		await page.keyboard.press("p");
		await expect(selection(page)).toHaveText(
			"8 nt of RNA-001: 11–14 and 27–30",
		);
		await page.keyboard.press("Escape");
		await expect(selection(page)).toHaveText("Cleared");
		await restore(page).click();
		await expect(selection(page)).toHaveText(
			"8 nt of RNA-001: 11–14 and 27–30",
		);
		await expect(drawing(page)).toBeFocused();
		await page.keyboard.press(`${MOD}+a`);
		await expect(selection(page)).toHaveText("72 nt of RNA-001 (1–72)");
	});

	test("says why a key did nothing", async ({ page }) => {
		await page.keyboard.press("p");
		await expect(readout(page)).toHaveText(
			"Select bases first: P adds their partners",
		);
		await page.keyboard.press("PageDown");
		await page.keyboard.press("PageDown");
		await page.keyboard.press("ArrowUp");
		await expect(readout(page)).toHaveText("A21 is not paired");
		await page.keyboard.press("s");
		await page.keyboard.press("s");
		await expect(readout(page)).toHaveText(
			"This stem or loop is selected already",
		);
		await page.keyboard.press("End");
		await page.keyboard.press("ArrowRight");
		await expect(readout(page)).toHaveText("U72 is the last base");
		await page.keyboard.press("0");
		for (let i = 0; i < 12; i++) await page.keyboard.press("+");
		await expect(readout(page)).toHaveText("It does not get any larger");
		await page.keyboard.press("0");
		await page.keyboard.press("Home");
		for (let i = 0; i < 2; i++) await page.keyboard.press("PageDown");
		await page.keyboard.press("ArrowRight");
		await expect(readout(page)).toContainText("C22 · unpaired");
	});

	test("what is said is heard again where a second key comes to the same", async ({
		page,
	}) => {
		const said = page.locator("[aria-live=polite].sr-only");
		await said.evaluate((at) => {
			const heard: string[] = [];
			(window as unknown as { heard: string[] }).heard = heard;
			new MutationObserver(() => heard.push(at.textContent ?? "")).observe(at, {
				childList: true,
				characterData: true,
				subtree: true,
			});
		});
		const heard = () =>
			page.evaluate(() =>
				(window as unknown as { heard: string[] }).heard
					.splice(0)
					.map((text) => text.trim()),
			);
		await page.keyboard.press("ArrowLeft");
		await expect.poll(heard).toEqual(["A1 is the first base"]);
		await page.keyboard.press("ArrowLeft");
		await expect.poll(heard).toEqual(["A1 is the first base"]);
		await page.keyboard.press("ArrowLeft");
		await expect.poll(heard).toEqual(["A1 is the first base"]);
		// Shift moves within what is selected already: the selection is the same, and where the cursor is now is told.
		await page.keyboard.press("s");
		await expect(said).toContainText("Stem 1 of RNA-001");
		await page.keyboard.press("Shift+ArrowRight");
		await expect(said).toHaveText(
			/^G2 · paired with C71 · Stem 1 · SHAPE [\d.]+ · selected$/,
		);
		await page.keyboard.press("Shift+ArrowRight");
		await expect(said).toHaveText(/^G3 · paired with C70 · Stem 1 · /);
		await expect(selection(page)).toContainText("Stem 1 of RNA-001");
	});

	test("the view follows the cursor, and Alt with the arrows moves the view alone", async ({
		page,
	}) => {
		for (let i = 0; i < 6; i++) await page.keyboard.press("+");
		await page.keyboard.press("End");
		await expect(base(page, 72)).toBeInViewport();
		await page.keyboard.press("PageUp");
		await page.keyboard.press("PageUp");
		const pane = await drawing(page).boundingBox();
		const at = await placeOf(page, 52);
		expect(at.x).toBeGreaterThan(pane?.x ?? 0);
		expect(at.y).toBeGreaterThan(pane?.y ?? 0);
		await page.keyboard.press("Alt+ArrowLeft");
		expect((await placeOf(page, 52)).x).toBeCloseTo(at.x + 40, 0);
		await page.keyboard.press("0");
		await expect(button(page, "Move the view left")).toHaveCount(0);
	});

	test("G selects a position, a range or a name, and a second Enter changes nothing", async ({
		page,
	}) => {
		const field = page.getByRole("textbox", { name: "Go to" });
		await page.keyboard.press("g");
		await expect(field).toBeFocused();
		await page.keyboard.type("stem");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("status")).toHaveText(
			"Which one? Stem 1, Stem 2 or Stem 3",
		);
		// A multiloop is a loop too.
		await field.fill("loop 1");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("status")).toHaveText(
			"Which one? Multiloop 1 or Hairpin loop 1",
		);
		await field.fill("99");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("status")).toHaveText(
			"Positions run from 1 to 72",
		);
		await field.fill("30");
		await page.keyboard.press("Enter");
		await expect(drawing(page)).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(readout(page)).toContainText("G30 · paired with C11");
		await expect(selection(page)).toHaveText("1 nt of RNA-001 (30)");
		// After another key it is no second Enter, and Space is another key.
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Enter");
		await expect(selection(page)).toHaveText("1 nt of RNA-001 (31)");
		await page.keyboard.press("g");
		// What was asked for is there, to be changed or written over.
		await expect(field).toHaveValue("30");
		await page.keyboard.type("c31");
		await page.keyboard.press("Enter");
		await page.keyboard.press("Space");
		await expect(selection(page)).not.toContainText("31");
		await page.keyboard.press("g");
		await page.keyboard.type("G31");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("status")).toHaveText(
			"Position 31 is C, not G",
		);
		await field.selectText();
		await page.keyboard.type("10-20");
		await page.keyboard.press("Enter");
		await expect(selection(page)).toHaveText("11 nt of RNA-001 (10–20)");
		await expect(readout(page)).toHaveText("RNA-001:10–20 · 11 nt");
		// It grows from there to either side.
		await page.keyboard.press("Shift+ArrowRight");
		await page.keyboard.press("Shift+ArrowRight");
		await expect(selection(page)).toHaveText("13 nt of RNA-001 (10–22)");
		await page.keyboard.press("g");
		await page.keyboard.type("hairpin 1");
		await page.keyboard.press("Enter");
		await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001:");
		await page.keyboard.press("g");
		await page.keyboard.press("Escape");
		await expect(drawing(page)).toBeFocused();
		await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001:");
	});

	test("a screen reader hears the cursor, the selection once, and what the drawing shows", async ({
		page,
	}) => {
		const said = page.locator("[aria-live=polite].sr-only");
		await expect(drawing(page)).toHaveAccessibleDescription(
			"Secondary structure of RNA-001: 72 nt, 21 base pairs in 3 stems. Coloured by SHAPE. Nothing is selected. The cursor is on A1 · paired with U72 · Stem 1 · SHAPE 0. The question mark shows every key",
		);
		await said.evaluate((at) => {
			const heard: string[] = [];
			(window as unknown as { heard: string[] }).heard = heard;
			new MutationObserver(() => heard.push(at.textContent ?? "")).observe(at, {
				childList: true,
				characterData: true,
				subtree: true,
			});
		});
		const heard = () =>
			page.evaluate(() =>
				(window as unknown as { heard: string[] }).heard.splice(0),
			);
		// The first key is told at once, and of those that follow soon the last.
		await drawing(page).evaluate(async (at) => {
			for (let i = 0; i < 3; i++) {
				at.dispatchEvent(
					new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
				);
				await new Promise((goesOn) => setTimeout(goesOn, 30));
			}
		});
		await expect(said).toContainText("C4 · paired with G69 · Stem 1");
		const told = await heard();
		expect(told).toHaveLength(2);
		expect(told[0]).toContain("G2 · paired with C71 · Stem 1");
		await base(page, 3).dblclick();
		await expect(said).toContainText("Stem 1 of RNA-001");
		expect(await heard()).toEqual([
			"Stem 1 of RNA-001: 1–7 and 66–72, 7 pairs. mean SHAPE 0.103",
		]);
		await expect(drawing(page)).toHaveAccessibleDescription(
			/\. Selected: Stem 1 of RNA-001: 1–7 and 66–72, 7 pairs\. mean SHAPE 0\.103\. The cursor is on G3 /,
		);
		// What each key did, where its base is and whether that is selected.
		await drawing(page).focus();
		await page.keyboard.press("ArrowLeft");
		await expect(said).toHaveText(
			/^G2 · paired with C71 · Stem 1 · SHAPE [\d.]+ · selected$/,
		);
		await page.keyboard.press("Space");
		await expect(said).toHaveText(
			/^G2 taken out\. 13 nt of RNA-001: 1, 3–7 and 66–72\. mean SHAPE [\d.]+$/,
		);
		await page.keyboard.press("Space");
		await expect(said).toContainText("Stem 1 of RNA-001");
		await page.keyboard.press("Home");
		for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
		await expect(said).toHaveText(/^U8 · unpaired · Multiloop 1 · SHAPE /);
		await page.keyboard.press("Space");
		await expect(said).toHaveText(/^U8 added\. 15 nt of RNA-001: /);
		await page.keyboard.press("Shift+ArrowRight");
		await expect(said).toHaveText(/^A9 added\. 16 nt of RNA-001: /);
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Enter");
		// Where Enter follows the arrow soon, what the arrow moved to is told with it and not before: "G10. " in front.
		await expect(said).toHaveText(
			// Both keys at once where the first is not told yet.
			/^((G10\. )?1 nt of RNA-001 \(10\)|G10 · .* · selected)\. Select again brings back 1–9 and 66–72$/,
		);
		// That is told once, and not with every step after it.
		await page.keyboard.press("Shift+ArrowRight");
		await expect(said).toHaveText(
			/^C11 added\. 2 nt of RNA-001 \(10–11\)\. mean SHAPE [\d.]+$/,
		);
		await page.keyboard.press("+");
		await expect(said).toHaveText(
			"125 % of its size in full view, with letters",
		);
		await page.keyboard.press("0");
		await expect(said).toHaveText("All of it is in view");
	});
});

test("what is selected is copied as sequence, as FASTA and with its pairs", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await opens(page);
	await base(page, 3).dblclick();
	const copy = page.getByRole("button", { name: /^Cop(y|ied)$/ });
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
	const copies = async (item: string) => {
		await copy.click();
		await page.getByRole("menuitem", { name: item }).click();
	};
	await copies("Sequence");
	await expect.poll(clipboard).toBe("AGGCUCG\nCGAGCCU");
	await expect(copy).toHaveText("Copied");
	// Nothing lies over the buttons, and the next copy need not wait.
	await copies("FASTA");
	await expect
		.poll(clipboard)
		.toBe(">RNA-001/1-7\nAGGCUCG\n>RNA-001/66-72\nCGAGCCU");
	// One record, as other programs read two strands: alone, neither would be balanced.
	await copies("With its pairs, dot-bracket");
	await expect
		.poll(clipboard)
		.toBe(">RNA-001/1-7,66-72\nAGGCUCG&CGAGCCU\n(((((((&)))))))");
	await expect(copy).toHaveText("Copy");
	// Pairs that leave the selection are missing from the copy, and it says so.
	await base(page, 7).click();
	await base(page, 11).click({ modifiers: ["Shift"] });
	await copies("With its pairs, dot-bracket");
	await expect
		.poll(clipboard)
		.toBe(
			">RNA-001/7-11 3 of these bases are paired with others\nGUAGC\n.....",
		);
	await expect(readout(page)).toHaveText(
		"Dot-bracket copied. 3 selected bases are paired outside the selection, and unpaired in the copy",
	);
	await drawing(page).focus();
	await page.keyboard.press(`${MOD}+c`);
	await expect.poll(clipboard).toBe("GUAGC");
	await page.keyboard.press("Escape");
	await page.keyboard.press(`${MOD}+c`);
	await expect(readout(page)).toHaveText(
		"Nothing was copied: nothing is selected",
	);
	await expect.poll(clipboard).toBe("GUAGC");
	// Pairs that cross have brackets of their own.
	await opens(page, "pseudoknot");
	await page.keyboard.press("Tab");
	await drawing(page).focus();
	await page.keyboard.press(`${MOD}+a`);
	await copies("With its pairs, dot-bracket");
	await expect
		.poll(clipboard)
		.toBe(
			">PK-1/1-36\nGGCGCAGUGGGCUAGCGCCACUCAAAGCCCACAUAA\n.[[[[.((((((..]]]]........))))))....",
		);
});

test("whatever a key selects, the menu can select as well", async ({
	page,
}) => {
	await opens(page);
	const does = async (item: RegExp) => {
		await button(page, "More for the selection").click();
		await page.getByRole("menuitem", { name: item }).click();
	};
	await base(page, 3).click();
	await does(/^Add the partners/);
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 3 and 70");
	await does(/^Select Stem 1/);
	await expect(selection(page)).toContainText("Stem 1 of RNA-001");
	await base(page, 45).click({ modifiers: [MOD] });
	await does(/^Add Hairpin loop 2/);
	await expect(selection(page)).toHaveText(
		"25 nt of RNA-001: 1–7, 42–52 and 66–72",
	);
	// What the first one says it does is what it does, and what was there can come back.
	await does(/^Select Hairpin loop 2/);
	await expect(selection(page)).toContainText("Hairpin loop 2 of RNA-001");
	await restore(page).click();
	await base(page, 3).dblclick();
	await button(page, "More for the selection").click();
	for (const name of [/^Select Stem 1/, /^Add Stem 1/])
		await expect(page.getByRole("menuitem", { name })).toHaveAttribute(
			"aria-disabled",
			"true",
		);
	await page.keyboard.press("Escape");
	await expect(selection(page)).toContainText("Stem 1 of RNA-001");
	// Why an item does nothing is told, as it is after its key.
	await button(page, "Clear").click();
	await base(page, 21).click();
	await does(/^Add the partners/);
	await expect(readout(page)).toHaveText(
		"None of the selected bases is paired",
	);
	await base(page, 3).dblclick();
	await button(page, "More for the selection").click();
	await page.keyboard.press("Escape");
	// The keyboard is on the button now, and Escape clears from there too.
	await expect(button(page, "More for the selection")).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(selection(page)).toHaveText("Cleared");
	// The button has gone with the selection, and the keyboard is not left nowhere.
	await expect(drawing(page)).toBeFocused();
	await restore(page).click();
	await button(page, "Clear").click();
	await expect(selection(page)).toHaveText("Cleared");
	await expect(drawing(page)).toBeFocused();
});

test("Colour by paints the bases with a track, or with none", async ({
	page,
}) => {
	await opens(page);
	const fills = () =>
		drawing(page)
			.locator("circle[data-position]")
			.evaluateAll(
				(all) => new Set(all.map((at) => at.getAttribute("fill"))).size,
			);
	const legend = page.locator("[data-slot=legend]");
	expect(await fills()).toBeGreaterThan(5);
	await expect(legend).toHaveText("not measured01SHAPE");
	const chooses = async (name: string) => {
		await page.getByRole("button", { name: /^Colour by/ }).click();
		await page.getByRole("menuitemradio", { name, exact: true }).click();
	};
	await chooses("SHAPE minus prediction");
	await expect(legend).toHaveText("not measured−11SHAPE minus prediction");
	await chooses("No colour");
	await expect(legend).toHaveCount(0);
	expect(await fills()).toBe(1);
	// The colour alone goes, and not what was measured.
	await base(page, 3).hover();
	await expect(readout(page)).toHaveText(
		/^G3 · paired with C70 · Stem 1 · SHAPE [\d.]+$/,
	);
	await chooses("SHAPE minus prediction");
	await base(page, 3).hover();
	await expect(readout(page)).toHaveText(
		/ · SHAPE minus prediction −?[\d.]+ · SHAPE [\d.]+$/,
	);
});

test("a base that was not measured is not taken for the lowest value", async ({
	page,
}) => {
	await opens(page);
	const dotted = await drawing(page)
		.locator("circle[stroke-dasharray]")
		.evaluateAll((all) => all.map((at) => at.getAttribute("data-position")));
	expect(dotted).toEqual(["12", "35", "58"]);
	await base(page, 12).hover();
	await expect(readout(page)).toHaveText(/ · SHAPE not measured$/);
});

test("wobble and non-canonical pairs are marked, and said", async ({
	page,
}) => {
	await opens(page);
	await expect(drawing(page).locator("[data-pair]")).toHaveCount(1);
	await base(page, 36).hover();
	await expect(readout(page)).toContainText(
		"G36 · paired with U58 (wobble) · Stem 3",
	);
});

test("Go to in a long RNA leads to letters that can be read, and zooming stays there", async ({
	page,
}) => {
	await opens(page, "large");
	await drawing(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("700");
	await page.keyboard.press("Enter");
	const pane = await drawing(page).boundingBox();
	if (!pane) throw new Error("no pane");
	const middle = { x: pane.x + pane.width / 2, y: pane.y + pane.height / 2 };
	const at = await placeOf(page, 700);
	expect(at.x).toBeCloseTo(middle.x, 0);
	expect(at.y).toBeCloseTo(middle.y, 0);
	await expect(
		drawing(page).locator("[data-slot=letters] text").first(),
	).toBeVisible();
	for (let i = 0; i < 3; i++) await button(page, "Zoom in").click();
	expect((await placeOf(page, 700)).x).toBeCloseTo(at.x, 0);
	// From a name to the next one.
	await button(page, "Go to…").click();
	await page.keyboard.type("stem 20");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toContainText("Stem 20 of lncRNA-7");
	const first = Number(
		/: (\d+)/.exec((await selection(page).textContent()) ?? "")?.[1],
	);
	const there = await placeOf(page, first);
	expect(there.x).toBeGreaterThan(pane.x + 40);
	expect(there.x).toBeLessThan(pane.x + pane.width - 40);
	expect(there.y).toBeGreaterThan(pane.y + 40);
	expect(there.y).toBeLessThan(pane.y + pane.height - 40);
});

test("Go to with the mouse moves nothing before it is known where to, and brings back near what was far", async ({
	page,
}) => {
	await opens(page, "large");
	for (let i = 0; i < 8; i++) await button(page, "Zoom in").click();
	const pane = await drawing(page).boundingBox();
	if (!pane) throw new Error("no pane");
	// As far from the first base as one hand movement goes.
	await page.mouse.move(pane.x + 60, pane.y + 60);
	await page.mouse.down();
	await page.mouse.move(pane.x + pane.width - 20, pane.y + pane.height - 20, {
		steps: 4,
	});
	await page.mouse.up();
	const there = await placeOf(page, 600);
	await button(page, "Go to…").click();
	await expect(page.getByRole("textbox", { name: "Go to" })).toBeFocused();
	expect(await placeOf(page, 600)).toEqual(there);
	await page.keyboard.press("Escape");
	await expect(drawing(page)).toBeFocused();
	expect(await placeOf(page, 600)).toEqual(there);
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	};
	await goes("700");
	const wide = await widthOf(page, 700);
	expect(wide).toBeGreaterThan(10);
	for (let i = 0; i < 9; i++) await page.keyboard.press("-");
	expect(await widthOf(page, 700)).toBeLessThan(4);
	await goes("700");
	expect(await widthOf(page, 700)).toBeGreaterThan(10);
});

test("a range is shown whole in a low pane too", async ({ page }) => {
	await page.goto("/?structure=large&height=480");
	await expect(base(page, 1)).toBeVisible({ timeout: 30_000 });
	await drawing(page).focus();
	const goes = async (text: string) => {
		await page.keyboard.press("g");
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	};
	const pane = await drawing(page).boundingBox();
	if (!pane) throw new Error("no pane");
	for (const [from, to] of [
		[1, 25],
		[40, 75],
		[300, 330],
		[800, 822],
	]) {
		await goes(`${from}`);
		await goes(`${from}-${to}`);
		await expect(selection(page)).toContainText(`(${from}–${to})`);
		for (let at = from; at <= to; at++) {
			const { x, y } = await placeOf(page, at);
			expect(x, `${at} of ${from}–${to}`).toBeGreaterThan(pane.x);
			expect(x, `${at} of ${from}–${to}`).toBeLessThan(pane.x + pane.width);
			expect(y, `${at} of ${from}–${to}`).toBeGreaterThan(pane.y);
			expect(y, `${at} of ${from}–${to}`).toBeLessThan(pane.y + pane.height);
		}
	}
});

test("what comes back is what is lost: not a run made shorter, not everything", async ({
	page,
}) => {
	await opens(page);
	await base(page, 10).click();
	await base(page, 40).click({ modifiers: ["Shift"] });
	await base(page, 30).click({ modifiers: ["Shift"] });
	await expect(selection(page)).toContainText("21 nt of RNA-001 (10–30)");
	await expect(restore(page)).toHaveCount(0);
	await base(page, 50).click();
	await expect(restore(page)).toHaveText("Select 10–30 again");
	// Everything is taken again with one key.
	await drawing(page).focus();
	await page.keyboard.press(`${MOD}+a`);
	await base(page, 50).click();
	await expect(restore(page)).toHaveText("Select 10–30 again");
	await restore(page).click();
	await expect(restore(page)).toHaveCount(0);
	// All of it takes the place of what was there, and clearing it does not lose that.
	await page.keyboard.press(`${MOD}+a`);
	await expect(restore(page)).toHaveText("Select 10–30 again");
	await page.keyboard.press("Escape");
	await expect(restore(page)).toHaveText("Select 10–30 again");
});

test("a click that went astray does not lose the stem or loop that was selected", async ({
	page,
}) => {
	await opens(page);
	const loop = drawing(page).getByText("Hairpin loop 1", { exact: true });
	await loop.click();
	await base(page, 50).click();
	await expect(restore(page)).toHaveText("Select Hairpin loop 1 again");
	// Nor does another one, nor clearing that base.
	await base(page, 52).click();
	await expect(restore(page)).toHaveText("Select Hairpin loop 1 again");
	await drawing(page).focus();
	await page.keyboard.press("Escape");
	await expect(restore(page)).toHaveText("Select Hairpin loop 1 again");
	await restore(page).click();
	await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001:");
	await expect(restore(page)).toHaveCount(0);
	// Whoever goes on to another one does not want it back, and comes to it step by step: a double click is one of them.
	await base(page, 45).dblclick();
	await expect(selection(page)).toContainText("Hairpin loop 2 of RNA-001:");
	await expect(restore(page)).toHaveCount(0);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001:");
	await page.keyboard.press(`${MOD}+Shift+z`);
	await expect(selection(page)).toContainText("Hairpin loop 2 of RNA-001:");
	// The same one again is no step.
	await base(page, 46).dblclick();
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toContainText("Hairpin loop 1 of RNA-001:");
});

test("Labels shows and hides the names", async ({ page }) => {
	await opens(page);
	const name = drawing(page).getByText("Multiloop 1", { exact: true });
	await expect(name).toBeVisible();
	await button(page, "Labels").click();
	await expect(name).toHaveCount(0);
	await expect(button(page, "Labels")).toHaveAttribute("aria-pressed", "false");
	await expect(drawing(page).getByText("40", { exact: true })).toBeVisible();
});

test("a pseudoknot is drawn across, and is selected as a stem is", async ({
	page,
}) => {
	await opens(page, "pseudoknot");
	await expect(readout(page)).toHaveText(
		"10 base pairs in 1 stem and 1 pseudoknot",
	);
	// On one of its lines, half way between the two strands.
	const line = await page
		.locator("[data-slot=crossing-pairs] path")
		.evaluate((at) => {
			const path = at as SVGPathElement;
			const middle = path
				.getPointAtLength(path.getTotalLength() / 8)
				.matrixTransform(path.getScreenCTM() ?? undefined);
			return { x: middle.x, y: middle.y };
		});
	await page.mouse.move(line.x, line.y);
	await expect(readout(page)).toHaveText(
		"Pseudoknot 1 · 2–5 and 15–18 · 4 pairs",
	);
	await page.mouse.click(line.x, line.y);
	await expect(selection(page)).toContainText("Pseudoknot 1 of PK-1");
	await button(page, "Clear").click();
	await base(page, 3).dblclick();
	await expect(selection(page)).toHaveText(
		"Pseudoknot 1 of PK-1: 2–5 and 15–18, 4 pairs",
	);
});

for (const [record, words] of [
	["one", "No base pairs"],
	["unpaired", "No base pairs"],
	["hairpin", "3 base pairs in 1 stem"],
	["large", /base pairs in \d+ stems$/],
] as const)
	test(`all of ${record} is in sight when it opens, at every size, with no word cut`, async ({
		page,
	}) => {
		for (const [width, height] of [
			[320, 400],
			[700, 460],
			[1300, 900],
		]) {
			await page.setViewportSize({ width, height });
			await opens(page, record);
			await expect(readout(page)).toHaveText(words);
			const cut = await drawing(page).evaluate((at) => {
				const pane = at.getBoundingClientRect();
				return [...at.querySelectorAll("circle, text")].filter((one) => {
					const box = one.getBoundingClientRect();
					return (
						box.left < pane.left ||
						box.right > pane.right ||
						box.top < pane.top - 1 ||
						box.bottom > pane.bottom + 1
					);
				}).length;
			});
			expect(cut).toBe(0);
		}
	});

test("what is measured and how to see the keys are not cut in a pane of middling width", async ({
	page,
}) => {
	const isCut = (slot: string) =>
		page
			.locator(`[data-slot=${slot}]`)
			.evaluate((at) => at.scrollWidth > at.clientWidth);
	for (const width of [620, 700, 800]) {
		await page.setViewportSize({ width, height: 520 });
		await opens(page, "kissing");
		await base(page, 11).hover();
		await expect(readout(page)).toHaveText(
			/^C11 · paired with G37 · Pseudoknot 1 · Hairpin loop 1 · SHAPE [\d.]+$/,
		);
		expect(await isCut("readout"), `the readout at ${width}`).toBe(false);
		await page.mouse.move(2, 2);
		await drawing(page).focus();
		await expect(
			selection(page)
				.getByText(/every key$/)
				.filter({ visible: true }),
		).toBeVisible();
		expect(await isCut("selection"), `the keys at ${width}`).toBe(false);
	}
});

test("in a small pane the drawing keeps its place whatever is said under it", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 480 });
	await opens(page);
	const box = () => drawing(page).boundingBox();
	const was = await box();
	await drawing(page).focus();
	await page.keyboard.press("s");
	expect(await box()).toEqual(was);
	for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowRight");
	await page.keyboard.press("Space");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("Enter");
	await expect(restore(page)).toBeVisible();
	expect(await box()).toEqual(was);
	await page.keyboard.press("g");
	await page.keyboard.type("stem");
	await page.keyboard.press("Enter");
	await expect(page.getByRole("status")).toContainText("Which one?");
	expect(await box()).toEqual(was);
	// And every button is there.
	await page.keyboard.press("Escape");
	for (const name of [
		"Copy",
		"More for the selection",
		"Clear",
		"Go to…",
		"Keys",
	])
		await expect(button(page, name)).toBeInViewport({ ratio: 1 });
});
