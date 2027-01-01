// The figure viewer on its development page (docs/design/design-system.md, section 6, "Viewers").
import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";

// The figure, 2400 by 1600 pixels, is shown at a quarter of its size: 600 by 400 in a pane of 632 by 432, 16 from each side.
test.use({ baseURL: DEV, viewport: { width: 664, height: 508 } });

const figure = (page: Page) => page.locator("[data-slot=figure]");
const picture = (page: Page) => figure(page).locator("img");
const area = (page: Page) => page.locator("[data-slot=area-line]");
/** In the figure's own pixels, as whoever listens hears it when they come to the figure. */
const isTaken = (
	page: Page,
	[x, y, width, height]: readonly [number, number, number, number],
) =>
	expect(figure(page)).toHaveAccessibleDescription(
		new RegExp(
			`^Area of ${width} by ${height} pixels, ${x} from the left and ${y} from the top`,
		),
	);
const spoken = (page: Page) => page.locator("[data-slot=announcer]");
const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });

async function opens(page: Page, query = "") {
	await page.goto(`/?figure${query}`);
	await expect(picture(page)).toBeVisible({ timeout: 30_000 });
}
/** A point of the pane, from its upper left corner. */
const at = async (page: Page, x: number, y: number) => {
	const box = await figure(page).boundingBox();
	if (!box) throw new Error("no figure is drawn");
	return [box.x + x, box.y + y] as const;
};
async function drags(
	page: Page,
	from: readonly [number, number],
	to: readonly [number, number],
) {
	await page.mouse.move(...(await at(page, ...from)));
	await page.mouse.down();
	await page.mouse.move(...(await at(page, ...to)), { steps: 5 });
}
const boxOf = async (page: Page, what = picture) => {
	const [x, y] = await at(page, 0, 0);
	const box = await what(page).boundingBox();
	if (!box) throw new Error("it is not drawn");
	return [box.x - x, box.y - y, box.width, box.height].map(Math.round);
};

test.describe("with the pointer", () => {
	test.beforeEach(({ page }) => opens(page));

	test("it opens as all of it, and stays so in a pane that changes its size", async ({
		page,
	}) => {
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		// Also once it has been looked at from near.
		await button(page, "Zoom in").click();
		await button(page, "Zoom out").click();
		await page.setViewportSize({ width: 364, height: 508 });
		await expect.poll(() => boxOf(page)).toEqual([16, 116, 300, 200]);
		await expect(figure(page)).toHaveAccessibleName(
			"volcano.png, 2400 by 1600 pixels",
		);
	});

	test("a drag takes an area, in the figure's own pixels, and nobody is told before it is done", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		expect(await boxOf(page, area)).toEqual([116, 66, 100, 100]);
		await expect(spoken(page)).toHaveText("");
		await page.mouse.up();
		await expect(spoken(page)).toHaveText(
			"Area of 400 by 400 pixels, 400 from the left and 200 from the top",
		);
		await isTaken(page, [400, 200, 400, 400]);
		// One beside the figure takes none, and leaves this.
		await drags(page, [4, 20], [10, 300]);
		await page.mouse.up();
		await isTaken(page, [400, 200, 400, 400]);
	});

	test("its corners and sides change it, also past each other, and what lies between moves it", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await drags(page, [216, 166], [266, 141]);
		await page.mouse.up();
		await isTaken(page, [400, 200, 600, 300]);
		await drags(page, [116, 100], [91, 300]);
		await page.mouse.up();
		await isTaken(page, [300, 200, 700, 300]);
		await drags(page, [180, 100], [190, 110]);
		await page.mouse.up();
		await isTaken(page, [340, 240, 700, 300]);
		// The right side goes beyond the left one.
		await drags(page, [276, 110], [51, 110]);
		await page.mouse.up();
		await isTaken(page, [140, 240, 200, 300]);
	});

	test("a press beside it lets it go, and so do Escape and Delete; one on it does nothing", async ({
		page,
	}) => {
		const draws = async () => {
			await drags(page, [116, 66], [216, 166]);
			await page.mouse.up();
			await expect(area(page)).toBeVisible();
		};
		await draws();
		await page.mouse.click(...(await at(page, 160, 110)));
		await expect(area(page)).toBeVisible();
		await page.mouse.click(...(await at(page, 400, 300)));
		await expect(area(page)).toHaveCount(0);
		for (const key of ["Escape", "Delete", "Backspace"]) {
			await draws();
			await page.keyboard.press(key);
			await expect(area(page)).toHaveCount(0);
		}
		// A hand that shakes takes none.
		await drags(page, [300, 300], [303, 303]);
		await page.mouse.up();
		await expect(area(page)).toHaveCount(0);
	});

	test("Escape while it is drawn brings back the one before", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await drags(page, [300, 200], [400, 350]);
		expect(await boxOf(page, area)).toEqual([300, 200, 100, 150]);
		await page.keyboard.press("Escape");
		expect(await boxOf(page, area)).toEqual([116, 66, 100, 100]);
		await page.mouse.move(...(await at(page, 420, 380)));
		await page.mouse.up();
		await isTaken(page, [400, 200, 400, 400]);
	});

	test("all of it can be taken, and a drag in that takes another area", async ({
		page,
	}) => {
		await page.mouse.click(...(await at(page, 300, 200)));
		await page.keyboard.press("ControlOrMeta+a");
		await isTaken(page, [0, 0, 2400, 1600]);
		expect(await boxOf(page, area)).toEqual([16, 16, 600, 400]);
		await button(page, "Zoom in").click();
		// Where the area goes on beyond the pane no side of it is seen.
		const [x, y, width, height] = await boxOf(page, area);
		expect(Math.max(x, y)).toBeLessThan(-4);
		expect(x + width).toBeGreaterThan(624);
		expect(y + height).toBeGreaterThan(424);
		await button(page, "Fit").click();
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await isTaken(page, [400, 200, 400, 400]);
	});

	test("a small one has no corners drawn over what is in it", async ({
		page,
	}) => {
		const corners = page.locator("[data-slot=area-corner]");
		await drags(page, [116, 66], [136, 86]);
		await page.mouse.up();
		await expect(area(page)).toBeVisible();
		await expect(corners).toHaveCount(0);
		await button(page, "Zoom in").click();
		await expect(corners).toHaveCount(4);
	});

	test("twice pressed, the figure is looked at from near there, or the area is, and then from far again", async ({
		page,
	}) => {
		const twice = async (x: number, y: number) =>
			page.mouse.dblclick(...(await at(page, x, y)));
		await twice(516, 116);
		// Three times as large, and what was pressed is where it was.
		expect(await boxOf(page)).toEqual([-984, -184, 1800, 1200]);
		await twice(300, 200);
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await twice(160, 110);
		// Beside it and under it is the room of the bars.
		expect(await boxOf(page, area)).toEqual([116, 16, 388, 388]);
		await expect(button(page, "Fit")).not.toHaveAttribute("aria-disabled");
		await twice(300, 200);
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		await expect(button(page, "Fit")).toHaveAttribute("aria-disabled", "true");
		await isTaken(page, [400, 200, 400, 400]);
	});

	test("plus goes to the area, and stops where its pixels are those of the screen", async ({
		page,
	}) => {
		await drags(page, [400, 150], [480, 230]);
		await page.mouse.up();
		for (let i = 0; i < 6; i++) await button(page, "Zoom in").click();
		const [x, y, width, height] = await boxOf(page, area);
		expect(Math.abs(x + width / 2 - 310)).toBeLessThan(2);
		expect(Math.abs(y + height / 2 - 210)).toBeLessThan(2);
		await expect(spoken(page)).toContainText("95 %");
		await button(page, "Zoom in").click();
		await expect(spoken(page)).toContainText("100 %");
		await button(page, "Zoom in").click();
		await button(page, "Zoom out").click();
		await expect(spoken(page)).toContainText("100 %");
	});

	test("after a button the keys are still those of the figure", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await button(page, "Zoom in").click();
		await page.keyboard.press("0");
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		await button(page, "Zoom in").click();
		await expect(figure(page)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(area(page)).toHaveCount(0);
		// With Tab on a button they work too, but for those that the button has itself.
		await button(page, "Zoom out").focus();
		await page.keyboard.press("0");
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		await button(page, "Zoom in").focus();
		await page.keyboard.press("Enter");
		expect((await boxOf(page))[2]).toBe(750);
		await expect(area(page)).toHaveCount(0);
	});

	test("the bars say where one is and take one elsewhere", async ({ page }) => {
		const bar = (way: string) => page.locator(`[data-slot=bar-${way}]`);
		const thumb = (way: string) =>
			bar(way).locator("[data-slot=bar-thumb]").boundingBox();
		await expect(bar("across")).toHaveCount(0);
		await drags(page, [36, 36], [76, 76]);
		await page.mouse.up();
		await page.mouse.dblclick(...(await at(page, 316, 216)));
		await page.mouse.click(...(await at(page, 300, 200)));
		await page.keyboard.press("ControlOrMeta+a");
		const box = await thumb("across");
		const frame = await bar("across").boundingBox();
		if (!box || !frame) throw new Error("no bar");
		// In the middle, and a third of it.
		expect(box.width / frame.width).toBeCloseTo(620 / 1832, 2);
		const middle = box.x + box.width / 2;
		await page.mouse.move(middle, box.y + 3);
		await page.mouse.down();
		await page.mouse.move(middle + 900, box.y + 3, { steps: 4 });
		const [x, , width] = await boxOf(page);
		expect(x + width).toBe(620 - 16);
		// The figure keeps clear of them: whatever is at the edge can be taken.
		const [, , seen] = await boxOf(page, figure);
		expect(seen).toBe(620);
		// Back to where it was taken.
		await page.mouse.move(middle, box.y + 3, { steps: 4 });
		await page.mouse.up();
		expect((await boxOf(page))[0]).toBe(-584);
		// Beside the thumb it goes one look further, and no area comes of it.
		await page.mouse.move(frame.x + 8, box.y + 3);
		await page.mouse.down();
		expect((await boxOf(page))[0]).toBe(-584 + 558);
		// Held it goes on until the thumb is there.
		await expect.poll(async () => (await boxOf(page))[0]).toBe(16);
		await page.mouse.up();
		// And no further than to the pointer.
		await button(page, "Zoom in").click();
		await button(page, "Zoom in").click();
		await page.keyboard.press("Home");
		await page.mouse.move(frame.x + 300, box.y + 3);
		await page.mouse.down();
		const held = async () => {
			const now = await thumb("across");
			return (
				now && now.x <= frame.x + 300 && now.x + now.width >= frame.x + 300
			);
		};
		await expect.poll(held).toBe(true);
		await page.waitForTimeout(300);
		expect(await held()).toBe(true);
		await page.mouse.up();
		await isTaken(page, [0, 0, 2400, 1600]);
		await expect(figure(page)).toBeFocused();
	});

	test("an area out of sight dims nothing and is not lost to a press, and a button at the edge shows it", async ({
		page,
	}) => {
		const back = button(page, "Show the area");
		await drags(page, [36, 36], [76, 76]);
		await page.mouse.up();
		for (let i = 0; i < 5; i++) await button(page, "Zoom in").click();
		await expect(back).toHaveCount(0);
		await page.mouse.move(...(await at(page, 300, 200)));
		await page.mouse.wheel(900, 900);
		await expect(area(page)).toHaveCount(0);
		await expect(page.locator("[data-slot=area-rest]")).toHaveCount(0);
		await page.mouse.click(...(await at(page, 300, 200)));
		await isTaken(page, [80, 80, 160, 160]);
		// It is in the corner towards the area.
		expect(await boxOf(page, () => back)).toEqual([10, 10, 28, 28]);
		await back.click();
		await expect(area(page)).toBeVisible();
		await expect(back).toHaveCount(0);
		await expect(figure(page)).toBeFocused();
		await isTaken(page, [80, 80, 160, 160]);
	});

	test("a side goes with the pointer at once, and the cursor says which one is held", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await page.mouse.move(...(await at(page, 216, 110)));
		await expect(figure(page)).toHaveCSS("cursor", "ew-resize");
		await page.mouse.down();
		await page.mouse.move(...(await at(page, 218, 110)));
		await page.mouse.up();
		await isTaken(page, [400, 200, 408, 400]);
		await page.mouse.move(...(await at(page, 218, 166)));
		await expect(figure(page)).toHaveCSS("cursor", "nwse-resize");
		await page.mouse.down();
		// Past the left side, and not past the upper one.
		await page.mouse.move(...(await at(page, 66, 166)), { steps: 3 });
		await expect(figure(page)).toHaveCSS("cursor", "nesw-resize");
		await page.mouse.up();
		// Let go of with a key it is not under the pointer any more.
		await page.keyboard.press("Escape");
		await expect(figure(page)).toHaveCSS("cursor", "crosshair");
	});

	test("plus and then minus is all of it again", async ({ page }) => {
		for (const times of [1, 3, 6]) {
			for (let i = 0; i < times; i++) await button(page, "Zoom in").click();
			await expect(button(page, "Fit")).not.toHaveAttribute("aria-disabled");
			for (let i = 0; i < times; i++) await button(page, "Zoom out").click();
			await expect(button(page, "Fit")).toHaveAttribute(
				"aria-disabled",
				"true",
			);
			expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		}
		await expect(spoken(page)).toContainText("All of it is in view");
	});

	test("a pinch zooms at the pointer, and the wheel moves what is larger than the pane", async ({
		page,
	}) => {
		const wheel = (right: number, down: number, ctrlKey = false) =>
			figure(page).dispatchEvent("wheel", {
				deltaX: right,
				deltaY: down,
				ctrlKey,
				clientX: at116[0],
				clientY: at116[1],
				bubbles: true,
				cancelable: true,
			});
		const at116 = await at(page, 116, 66);
		// With all of it in view there is nowhere to go.
		await wheel(50, 50);
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		for (let i = 0; i < 4; i++) await wheel(0, -60, true);
		const [x, y, width] = await boxOf(page);
		expect(width).toBeGreaterThan(1500);
		// What was under the pointer still is.
		expect(Math.abs((116 - x) / width - 100 / 600)).toBeLessThan(0.002);
		await wheel(100, 50);
		expect((await boxOf(page)).slice(0, 2)).toEqual([x - 100, y - 50]);
		// A wheel that turns one way goes sideways with Shift.
		await figure(page).dispatchEvent("wheel", {
			deltaX: 0,
			deltaY: 30,
			shiftKey: true,
			bubbles: true,
			cancelable: true,
		});
		expect((await boxOf(page)).slice(0, 2)).toEqual([x - 130, y - 50]);
		await button(page, "Fit").click();
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
	});

	test("in a pane that has grown past it, all of it is shown, and nothing gets larger with minus", async ({
		page,
	}) => {
		await button(page, "Zoom in").click();
		expect((await boxOf(page))[2]).toBe(750);
		await page.setViewportSize({ width: 1032, height: 748 });
		await expect.poll(() => boxOf(page)).toEqual([20, 16, 960, 640]);
		await expect(button(page, "Zoom out")).toHaveAttribute(
			"aria-disabled",
			"true",
		);
	});

	test("while the space bar is down a drag moves the figure, and takes no area", async ({
		page,
	}) => {
		for (let i = 0; i < 4; i++) await button(page, "Zoom in").click();
		const [x, y] = await boxOf(page);
		await figure(page).focus();
		await page.keyboard.down(" ");
		await drags(page, [300, 200], [340, 180]);
		await page.mouse.up();
		await page.keyboard.up(" ");
		expect((await boxOf(page)).slice(0, 2)).toEqual([x + 40, y - 20]);
		await expect(area(page)).toHaveCount(0);
		await drags(page, [300, 200], [340, 180]);
		await page.mouse.up();
		await expect(area(page)).toBeVisible();
	});

	test("the space bar does that too where nobody has pressed in the figure, and nowhere else", async ({
		page,
	}) => {
		// With all of it in view there is nothing to move.
		await page.mouse.move(...(await at(page, 300, 200)));
		await page.keyboard.down(" ");
		await expect(figure(page)).toHaveCSS("cursor", "default");
		await page.keyboard.up(" ");
		await expect(figure(page)).toHaveCSS("cursor", "crosshair");
		await page.evaluate(() => (document.activeElement as HTMLElement).blur());
		await page.keyboard.down("Control");
		await page.mouse.wheel(0, -200);
		await page.keyboard.up("Control");
		const [x, y] = await boxOf(page);
		expect(x).toBeLessThan(0);
		await page.keyboard.down(" ");
		await expect(figure(page)).toHaveCSS("cursor", "grab");
		await drags(page, [300, 200], [340, 180]);
		await expect(figure(page)).toHaveCSS("cursor", "grabbing");
		// Let go of first, the drag goes on as it was.
		await page.keyboard.up(" ");
		await page.mouse.move(...(await at(page, 350, 180)));
		await page.mouse.up();
		expect((await boxOf(page)).slice(0, 2)).toEqual([x + 50, y - 20]);
		await expect(area(page)).toHaveCount(0);
		// On a button it presses that.
		await button(page, "Fit").focus();
		await page.keyboard.press(" ");
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
	});

	test("an area goes on beyond the edge of the pane", async ({ page }) => {
		for (let i = 0; i < 6; i++) await button(page, "Zoom in").click();
		await drags(page, [300, 200], [660, 200]);
		const before = (await boxOf(page))[0];
		await expect
			.poll(async () => (await boxOf(page))[0])
			.toBeLessThan(before - 50);
		// The area grows with that, though the pointer lies still.
		expect((await boxOf(page, area))[0]).toBeLessThan(250);
		await page.mouse.move(...(await at(page, 500, 300)));
		await page.mouse.up();
		await expect(area(page)).toBeVisible();
		const [, , width] = await boxOf(page, area);
		expect(width).toBeGreaterThan(250);
	});
});

test.describe("with the keyboard", () => {
	test.beforeEach(async ({ page }) => {
		await opens(page);
		await figure(page).focus();
	});

	test("Enter takes an area, the arrows move it, and with Shift they change its size", async ({
		page,
	}) => {
		await page.keyboard.press("Enter");
		await isTaken(page, [568, 368, 1264, 864]);
		// A press goes one pixel of the screen, which are four of the figure, and a key that is held goes on faster.
		await page.keyboard.press("ArrowRight");
		await isTaken(page, [572, 368, 1264, 864]);
		await page.keyboard.down("ArrowUp");
		await page.keyboard.down("ArrowUp");
		await page.keyboard.up("ArrowUp");
		await isTaken(page, [572, 332, 1264, 864]);
		await page.keyboard.press("Shift+ArrowLeft");
		await page.keyboard.press("Shift+ArrowDown");
		await isTaken(page, [572, 332, 1260, 868]);
		// Once more Enter leaves it as it is.
		await page.keyboard.press("Enter");
		await isTaken(page, [572, 332, 1260, 868]);
	});

	test("with a key that is held it is told once what came of it", async ({
		page,
	}) => {
		await page.keyboard.press("Enter");
		await expect(spoken(page)).toContainText("Area of 1264");
		const said = await spoken(page).evaluateHandle((at) => {
			const said: string[] = [];
			new MutationObserver(() => {
				const text = at.textContent ?? "";
				if (text) said.push(text);
			}).observe(at, { subtree: true, childList: true, characterData: true });
			return said;
		});
		await page.keyboard.down("Shift");
		for (let i = 0; i < 60; i++) await page.keyboard.down("ArrowLeft");
		await page.keyboard.up("ArrowLeft");
		await page.keyboard.up("Shift");
		// It does not pass the side that stays.
		await expect(spoken(page)).toContainText(
			"Area of 1 by 864 pixels, 568 from the left",
		);
		await page.waitForTimeout(600);
		const sizes = (await said.jsonValue()).join().match(/Area of \d+/g);
		// What was told before can still stand there.
		expect(new Set(sizes)).toEqual(new Set(["Area of 1264", "Area of 1"]));
	});

	test("plus, minus and 0 zoom, and what cannot go on says so without a message over the figure", async ({
		page,
	}) => {
		await page.keyboard.press("-");
		await expect(spoken(page)).toContainText("All of it is in view");
		await page.keyboard.press("+");
		await expect(spoken(page)).toContainText("31 %");
		expect((await boxOf(page))[2]).toBe(750);
		// Without an area the arrows move the figure.
		await page.keyboard.press("ArrowRight");
		expect((await boxOf(page))[0]).toBe(-57 - 40);
		await page.keyboard.press("0");
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		for (let i = 0; i < 24; i++) await page.keyboard.press("+");
		await expect(spoken(page)).toContainText("It does not get any larger");
		await expect(button(page, "Zoom in")).toBeDisabled();
		await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
	});

	test("zoomed in, the view follows the area", async ({ page }) => {
		for (let i = 0; i < 6; i++) await page.keyboard.press("+");
		await page.keyboard.press("Enter");
		for (let i = 0; i < 40; i++) await page.keyboard.down("ArrowRight");
		const [x, , width] = await boxOf(page, area);
		expect(x + width).toBe(620 - 16);
	});

	test("of an area that is larger than the pane the side that is changed stays in sight", async ({
		page,
	}) => {
		await drags(page, [116, 66], [516, 366]);
		await page.mouse.up();
		for (let i = 0; i < 6; i++) await page.keyboard.press("+");
		await page.mouse.move(...(await at(page, 300, 200)));
		await page.mouse.wheel(3000, 3000);
		const [x, y, width, height] = await boxOf(page);
		const corner = [x + (width * 2000) / 2400, y + (height * 1400) / 1600];
		expect(Math.abs(corner[0] - 300)).toBeLessThan(310);
		expect(Math.abs(corner[1] - 200)).toBeLessThan(200);
		await page.keyboard.press("Shift+ArrowRight");
		await page.keyboard.press("Shift+ArrowDown");
		await isTaken(page, [400, 200, 1601, 1201]);
		expect((await boxOf(page)).slice(0, 2)).toEqual([x, y]);
		// Moved to the left, it is its left side that one wants to see.
		await page.keyboard.press("ArrowLeft");
		expect((await boxOf(page, area))[0]).toBe(16);
	});

	test("Enter shows an area from near, wherever it is, and then all of it again", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await page.keyboard.press("Enter");
		const near = [116, 16, 388, 388];
		expect(await boxOf(page, area)).toEqual(near);
		await page.keyboard.press("End");
		await expect(area(page)).toHaveCount(0);
		await page.keyboard.press("Enter");
		expect(await boxOf(page, area)).toEqual(near);
		await page.keyboard.press("Enter");
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		await isTaken(page, [400, 200, 400, 400]);
	});

	test("what was done to an area is undone and done again, a held key as one step", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		for (let i = 0; i < 9; i++) await page.keyboard.down("ArrowRight");
		await page.keyboard.up("ArrowRight");
		await expect(spoken(page)).toContainText("Area of 400 by 400 pixels, 6");
		await page.mouse.click(...(await at(page, 500, 380)));
		await expect(area(page)).toHaveCount(0);
		await page.keyboard.press("ControlOrMeta+z");
		await isTaken(page, [660, 200, 400, 400]);
		await page.keyboard.press("ControlOrMeta+z");
		await isTaken(page, [400, 200, 400, 400]);
		await page.keyboard.press("ControlOrMeta+z");
		await expect(area(page)).toHaveCount(0);
		await page.keyboard.press("ControlOrMeta+z");
		await expect(area(page)).toHaveCount(0);
		await page.keyboard.press("Shift+ControlOrMeta+z");
		await isTaken(page, [400, 200, 400, 400]);
		await page.keyboard.press("Shift+ControlOrMeta+z");
		await isTaken(page, [660, 200, 400, 400]);
		// Another area ends what could be done again.
		await drags(page, [316, 266], [416, 366]);
		await page.mouse.up();
		await page.keyboard.press("Shift+ControlOrMeta+z");
		await isTaken(page, [1200, 1000, 400, 400]);
		await page.keyboard.press("ControlOrMeta+z");
		await isTaken(page, [660, 200, 400, 400]);
	});

	test("a page, the beginning and the end are a key away", async ({ page }) => {
		for (let i = 0; i < 4; i++) await page.keyboard.press("+");
		const [x, y] = await boxOf(page);
		await page.keyboard.press("PageDown");
		const down = await boxOf(page);
		expect(down[0]).toBe(x);
		expect(down[1]).toBeLessThan(y - 200);
		await page.keyboard.press("PageUp");
		expect((await boxOf(page))[1]).toBeGreaterThan(down[1] + 200);
		await page.keyboard.press("End");
		const [left, top, width, height] = await boxOf(page);
		expect([left + width, top + height]).toEqual([604, 404]);
		await page.keyboard.press("Home");
		expect((await boxOf(page)).slice(0, 2)).toEqual([16, 16]);
	});
});

test.describe("copied", () => {
	/** What the clipboard would get: its sides, and the colour of its first pixel. The clipboard itself is left alone. */
	const catches = (page: Page) =>
		page.evaluate(() => {
			navigator.clipboard.write = async ([item]) => {
				const image = await createImageBitmap(await item.getType("image/png"));
				const canvas = new OffscreenCanvas(image.width, image.height);
				const on = canvas.getContext("2d");
				on?.drawImage(image, 0, 0);
				const pixel = [...(on?.getImageData(0, 0, 1, 1).data ?? [])];
				Object.assign(window, {
					caught: [image.width, image.height, ...pixel],
				});
			};
		});
	const caught = (page: Page) =>
		page.evaluate(() => (window as unknown as { caught: number[] }).caught);

	test("it is the area, or all of it where there is none, as it is in the file", async ({
		page,
	}) => {
		await opens(page);
		await catches(page);
		await button(page, "Copy").click();
		await expect(button(page, "Copied")).toBeVisible();
		expect(await caught(page)).toEqual([2400, 1600, 255, 255, 255, 255]);
		await expect(button(page, "Copy")).toBeVisible();
		// From the axis on, which is drawn from 199 to 201.
		await drags(page, [66, 200], [166, 300]);
		await page.mouse.up();
		await isTaken(page, [200, 736, 400, 400]);
		// Also right after a button.
		await button(page, "Zoom in").click();
		await page.keyboard.press("ControlOrMeta+c");
		await expect.poll(() => caught(page)).toEqual([400, 400, 51, 51, 51, 255]);
		await expect(spoken(page)).toContainText("Area copied");
	});

	test("one without a ground of its own is on white, as it is here, and one of lines is large enough to print", async ({
		page,
	}) => {
		await opens(page, "=clear");
		await catches(page);
		await button(page, "Copy").click();
		await expect
			.poll(() => caught(page))
			.toEqual([2400, 1600, 255, 255, 255, 255]);
		await opens(page, "=lines");
		await catches(page);
		await button(page, "Copy").click();
		await expect
			.poll(async () => (await caught(page))?.slice(0, 2))
			.toEqual([3000, 1839]);
	});

	test("where the clipboard takes nothing, it says so", async ({ page }) => {
		await opens(page);
		await page.evaluate(() => {
			navigator.clipboard.write = async () => {
				throw new Error("The window is not in front.");
			};
		});
		await button(page, "Copy").click();
		await expect(page.locator("[data-sonner-toast]")).toContainText(
			"Not copied: the system did not take it.",
		);
	});
});

test.describe("read from its file", () => {
	test("it waits without a word at first, and then says what for", async ({
		page,
	}) => {
		await page.goto("/?figure&file=slow");
		await expect(page.getByText("Reading volcano.png…")).toBeVisible({
			timeout: 30_000,
		});
		await expect(spoken(page)).toHaveText("volcano.png is being read");
		await expect(picture(page)).toBeVisible();
		await expect(spoken(page)).toContainText("volcano.png is shown.");
	});

	test("one that was not read says why, and can be read again", async ({
		page,
	}) => {
		await page.goto("/?figure&file=refused");
		await expect(
			page.getByText("The file is missing or cannot be read."),
		).toBeVisible({ timeout: 30_000 });
		await expect(spoken(page)).toHaveText(
			"The file is missing or cannot be read.",
		);
		await button(page, "Read it again").click();
		await expect(picture(page)).toBeVisible();
		// Whoever asked for it is at the figure now.
		await expect(figure(page)).toBeFocused();
	});

	test("whoever asks for it again in vain can ask once more", async ({
		page,
	}) => {
		await page.goto("/?figure&file=never");
		const again = button(page, "Read it again");
		await expect(again).toBeVisible({ timeout: 30_000 });
		await again.focus();
		await page.keyboard.press("Enter");
		await expect(page.getByText("Tried 2 times")).toBeVisible();
		await expect(again).toBeFocused();
	});

	test("one that is not a picture is not drawn as a broken one", async ({
		page,
	}) => {
		await page.goto("/?figure&file=broken");
		await expect(
			page.getByText("The file is damaged, or it is not a picture."),
		).toBeVisible({ timeout: 30_000 });
		await expect(picture(page)).toHaveCount(0);
	});

	test("what has to be known of its version stands over it", async ({
		page,
	}) => {
		await opens(page, "&file=changed");
		const changed = "The file has changed since it was added to the project.";
		await expect(page.locator("main").getByText(changed)).toBeVisible();
		await expect(spoken(page)).toHaveText(changed);
		await opens(page, "&file=gone");
		await expect(
			page
				.locator("main")
				.getByText(
					"The version you opened is gone: this is the file as it is now.",
				),
		).toBeVisible();
	});

	test("it is shown under the policy that the app's window has for pictures", async ({
		page,
	}) => {
		const policy: string = JSON.parse(
			await readFile(
				new URL("../src-tauri/tauri.conf.json", import.meta.url),
				"utf8",
			),
		).app.security.csp;
		const of = (what: string) =>
			policy.split("; ").find((one) => one.startsWith(what));
		// The page of the tests needs more for its scripts than the app's has, so this is the part for pictures alone.
		const pictures =
			of("img-src") ?? of("default-src")?.replace("default-src", "img-src");
		await page.route("**/?figure", async (route) => {
			const response = await route.fetch();
			await route.fulfill({
				response,
				headers: {
					...response.headers(),
					"content-security-policy": pictures ?? "img-src 'none'",
				},
			});
		});
		await opens(page);
	});

	test("nothing in an SVG runs, and it fetches nothing", async ({ page }) => {
		const asked: string[] = [];
		page.on("request", (one) => asked.push(one.url()));
		await opens(page, "=hostile");
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		expect(await page.evaluate(() => "ran" in window)).toBe(false);
		expect(asked.filter((one) => one.includes("outside"))).toEqual([]);
	});
});
