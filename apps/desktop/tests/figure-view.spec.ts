// The figure viewer on its development page (docs/design/design-system.md, section 6, "Viewers").
import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { DEV, MODULES } from "./components-page";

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
/** What is seen: the same words can be spoken at that time. On a slow machine it is also said that the file is being read. */
const seen = (page: Page, text: string) => page.locator("main").getByText(text);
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

/** The colour that is seen at a point of the pane. */
async function colourAt(page: Page, x: number, y: number) {
	const [left, top] = await at(page, x, y);
	const shot = await page.screenshot({
		clip: { x: Math.round(left), y: Math.round(top), width: 1, height: 1 },
	});
	return page.evaluate(async (data) => {
		const image = await createImageBitmap(
			await (await fetch(`data:image/png;base64,${data}`)).blob(),
		);
		const on = new OffscreenCanvas(1, 1).getContext("2d");
		on?.drawImage(image, 0, 0);
		return [...(on?.getImageData(0, 0, 1, 1).data ?? [])].slice(0, 3);
	}, shot.toString("base64"));
}

test.describe("with the pointer", () => {
	test.beforeEach(({ page }) => opens(page));

	test("an area ends where the pointer was let go, however fast that was", async ({
		page,
	}) => {
		await page.mouse.move(...(await at(page, 116, 66)));
		const to = await at(page, 216, 166);
		await Promise.all([
			page.mouse.down(),
			page.mouse.move(...to),
			page.mouse.up(),
		]);
		await isTaken(page, [400, 200, 400, 400]);
		// It is moved as fast.
		await page.mouse.move(...(await at(page, 150, 100)));
		const further = await at(page, 175, 125);
		await Promise.all([
			page.mouse.down(),
			page.mouse.move(...further),
			page.mouse.up(),
		]);
		await isTaken(page, [500, 300, 400, 400]);
	});

	test("nobody has to drag: a press, and one with Shift, take what lies between them", async ({
		page,
	}) => {
		await page.mouse.click(...(await at(page, 116, 66)));
		await expect(area(page)).toHaveCount(0);
		await page.keyboard.down("Shift");
		await page.mouse.click(...(await at(page, 216, 166)));
		await isTaken(page, [400, 200, 400, 400]);
		// It is still from the first one on, also where the other one is taken anew at once.
		await page.mouse.click(...(await at(page, 191, 116)));
		await isTaken(page, [400, 200, 300, 200]);
		// Two presses there are none that go closer.
		await page.mouse.dblclick(...(await at(page, 191, 116)));
		await page.keyboard.up("Shift");
		await isTaken(page, [400, 200, 300, 200]);
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
		await page.keyboard.press("ControlOrMeta+z");
		await isTaken(page, [400, 200, 400, 400]);
	});

	test("with Shift an area goes on from where it was begun, and one that was moved from its far corner", async ({
		page,
	}) => {
		const further = async (x: number, y: number) => {
			await page.keyboard.down("Shift");
			await page.mouse.click(...(await at(page, x, y)));
			await page.keyboard.up("Shift");
		};
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await further(316, 266);
		await isTaken(page, [400, 200, 800, 800]);
		await further(66, 166);
		await isTaken(page, [200, 200, 200, 400]);
		// Moved by 50 to the right.
		await drags(page, [90, 120], [140, 120]);
		await page.mouse.up();
		await isTaken(page, [400, 200, 200, 400]);
		await further(66, 266);
		await isTaken(page, [200, 200, 400, 800]);
		// With the keys too.
		await drags(page, [316, 66], [416, 166]);
		await page.mouse.up();
		await page.keyboard.press("ArrowDown");
		await isTaken(page, [1200, 204, 400, 400]);
		await further(266, 266);
		await isTaken(page, [1000, 204, 600, 796]);
		// Its corner stays where it is then, as of one that was drawn.
		await further(391, 91);
		await isTaken(page, [1500, 204, 100, 96]);
		// After a step back it is not known any more where it was begun.
		await page.keyboard.press("Escape");
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await drags(page, [316, 166], [416, 266]);
		await page.mouse.up();
		await page.keyboard.press("ControlOrMeta+z");
		await isTaken(page, [400, 200, 400, 400]);
		await further(66, 266);
		await isTaken(page, [200, 200, 600, 800]);
		// And so does one that was taken with the keys.
		await page.keyboard.press("Escape");
		await page.keyboard.press("Enter");
		await expect(area(page)).toBeVisible();
		await further(16, 16);
		await expect(figure(page)).toHaveAccessibleDescription(
			/, 0 from the left and 0 from the top/,
		);
		await expect(figure(page)).not.toHaveAccessibleDescription(
			/^Area of 2400 by 1600/,
		);
	});

	test("a press with Shift at the edge of the pane does not make the view run on", async ({
		page,
	}) => {
		for (let i = 0; i < 6; i++) await button(page, "Zoom in").click();
		const before = await boxOf(page);
		await page.mouse.click(...(await at(page, 300, 200)));
		await page.keyboard.down("Shift");
		await page.mouse.move(...(await at(page, 1, 300)));
		await page.mouse.down();
		await page.waitForTimeout(200);
		await page.mouse.up();
		await page.keyboard.up("Shift");
		await expect(area(page)).toBeVisible();
		expect(await boxOf(page)).toEqual(before);
		// Held and drawn beyond it, it goes on like any other.
		await page.keyboard.down("Shift");
		await drags(page, [200, 200], [-10, 210]);
		await expect
			.poll(async () => (await boxOf(page))[0])
			.toBeGreaterThan(before[0] + 50);
		await page.mouse.up();
		await page.keyboard.up("Shift");
	});

	test("on a Mac Ctrl and a press is the other button, and Ctrl+A no key of the figure", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			Object.defineProperty(navigator, "platform", { value: "MacIntel" }),
		);
		await opens(page);
		await page.keyboard.down("Control");
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await page.keyboard.up("Control");
		await page.waitForTimeout(100);
		await expect(area(page)).toHaveCount(0);
		await figure(page).focus();
		await page.keyboard.press("Control+a");
		await page.waitForTimeout(100);
		await expect(area(page)).toHaveCount(0);
		await page.keyboard.press("Meta+a");
		await isTaken(page, [0, 0, 2400, 1600]);
	});

	test("a drag ends where nobody was told that the button was let go, or where the system takes it away", async ({
		page,
	}) => {
		const sends = (
			what: string,
			more: { pointerId?: number; buttons?: number },
		) =>
			figure(page).evaluate(
				(on, [what, more]) => {
					on.dispatchEvent(
						new PointerEvent(what, {
							bubbles: true,
							pointerId: 1,
							clientX: 500,
							clientY: 400,
							...more,
						}),
					);
				},
				[what, more] as const,
			);
		await drags(page, [116, 66], [216, 166]);
		// Another finger is none of it.
		await sends("pointermove", { pointerId: 7, buttons: 1 });
		expect(await boxOf(page, area)).toEqual([116, 66, 100, 100]);
		await sends("pointermove", { buttons: 0 });
		await isTaken(page, [400, 200, 400, 400]);
		await page.mouse.up();
		await drags(page, [300, 200], [400, 350]);
		expect(await boxOf(page, area)).toEqual([300, 200, 100, 150]);
		await sends("pointercancel", {});
		expect(await boxOf(page, area)).toEqual([116, 66, 100, 100]);
		await page.mouse.up();
		await isTaken(page, [400, 200, 400, 400]);
	});

	test("only the first button takes an area; the middle one moves the figure", async ({
		page,
	}) => {
		await page.evaluate(() =>
			addEventListener("contextmenu", (event) => event.preventDefault()),
		);
		for (let i = 0; i < 4; i++) await button(page, "Zoom in").click();
		const [x, y] = await boxOf(page);
		for (const button of ["right", "middle"] as const) {
			await page.mouse.move(...(await at(page, 300, 200)));
			await page.mouse.down({ button });
			await page.mouse.move(...(await at(page, 340, 180)), { steps: 3 });
			await page.mouse.up({ button });
			await expect(area(page)).toHaveCount(0);
			const way = button === "middle" ? [40, -20] : [0, 0];
			expect((await boxOf(page)).slice(0, 2)).toEqual([x + way[0], y + way[1]]);
		}
	});

	test("the rest of the figure dims, and the area keeps its colours", async ({
		page,
	}) => {
		expect(await colourAt(page, 400, 30)).toEqual([255, 255, 255]);
		await drags(page, [380, 20], [420, 40]);
		await page.mouse.up();
		expect(await colourAt(page, 400, 30)).toEqual([255, 255, 255]);
		expect(await colourAt(page, 300, 30)).toEqual([204, 204, 204]);
	});

	test("zoomed in after the pane has grown, it is larger at once", async ({
		page,
	}) => {
		await button(page, "Zoom in").click();
		await page.setViewportSize({ width: 1032, height: 748 });
		await expect.poll(() => boxOf(page)).toEqual([20, 16, 960, 640]);
		await button(page, "Zoom in").click();
		expect((await boxOf(page))[2]).toBeGreaterThan(1100);
	});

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
		// And no further than to the pointer, from either side.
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
		for (const from of ["Home", "End"]) {
			if (from === "End") {
				await page.mouse.up();
				await page.keyboard.press(from);
				await page.mouse.down();
			}
			await expect.poll(held).toBe(true);
			await page.waitForTimeout(300);
			expect(await held()).toBe(true);
		}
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
		// It is in the corner towards the area, and so is its arrow.
		expect(await boxOf(page, () => back)).toEqual([10, 10, 28, 28]);
		const way = await back
			.locator("svg")
			.evaluate((arrow) => Number.parseFloat(getComputedStyle(arrow).rotate));
		expect(Math.abs(way + 135)).toBeLessThan(20);
		await back.click();
		await expect(area(page)).toBeVisible();
		await expect(back).toHaveCount(0);
		await expect(figure(page)).toBeFocused();
		await isTaken(page, [80, 80, 160, 160]);
		// Whoever is on it with the keys is at the figure once it goes.
		await page.keyboard.press("End");
		await back.focus();
		await page.keyboard.press("0");
		await expect(back).toHaveCount(0);
		await expect(figure(page)).toBeFocused();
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
		// The wheel has turned before the page has heard of it.
		await expect.poll(async () => (await boxOf(page))[0]).toBeLessThan(0);
		const [x, y] = await boxOf(page);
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
		// And so to the left and up.
		await page.keyboard.press("Escape");
		await page.keyboard.press("End");
		await drags(page, [300, 200], [-20, -20]);
		const [left, top] = await boxOf(page);
		await expect
			.poll(async () => (await boxOf(page))[0])
			.toBeGreaterThan(left + 50);
		expect((await boxOf(page))[1]).toBeGreaterThan(top + 20);
		await page.mouse.up();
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
		const [was] = await boxOf(page);
		await page.mouse.wheel(3000, 3000);
		await expect.poll(async () => (await boxOf(page))[0]).not.toBe(was);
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

	test("each step back is one that was seen", async ({ page }) => {
		// The system waits before it repeats a key that is held.
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await page.keyboard.down("ArrowRight");
		await page.waitForTimeout(600);
		for (let i = 0; i < 3; i++) await page.keyboard.down("ArrowRight");
		await page.keyboard.up("ArrowRight");
		await page.keyboard.press("ControlOrMeta+z");
		await isTaken(page, [400, 200, 400, 400]);
		// After a step back a key begins another one.
		await page.keyboard.press("Shift+ArrowRight");
		await isTaken(page, [400, 200, 404, 400]);
		await page.keyboard.press("ControlOrMeta+z");
		await page.keyboard.press("ArrowDown");
		await isTaken(page, [400, 204, 400, 400]);
		await page.keyboard.press("ControlOrMeta+z");
		await isTaken(page, [400, 200, 400, 400]);
		// What changes nothing is none.
		await drags(page, [166, 116], [20, 20]);
		await page.mouse.up();
		await isTaken(page, [0, 0, 400, 400]);
		await page.keyboard.press("ArrowLeft");
		await page.waitForTimeout(450);
		await page.keyboard.press("ArrowUp");
		await drags(page, [60, 60], [80, 80]);
		await page.mouse.move(...(await at(page, 60, 60)));
		await page.mouse.up();
		await page.keyboard.press("ControlOrMeta+z");
		await isTaken(page, [400, 200, 400, 400]);
	});

	test("quick presses of a key are one step, and a drag between two of them is one of its own", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
		await isTaken(page, [412, 200, 400, 400]);
		await drags(page, [166, 116], [176, 116]);
		await page.mouse.up();
		await isTaken(page, [452, 200, 400, 400]);
		await page.keyboard.press("ArrowRight");
		await isTaken(page, [456, 200, 400, 400]);
		for (const x of [452, 412, 400]) {
			await page.keyboard.press("ControlOrMeta+z");
			await isTaken(page, [x, 200, 400, 400]);
		}
	});

	test("many steps can be gone back, and the area is seen after each", async ({
		page,
	}) => {
		for (let i = 0; i < 6; i++) {
			await drags(page, [36 + i * 40, 36], [66 + i * 40, 66]);
			await page.mouse.up();
		}
		for (let i = 0; i < 6; i++) await page.keyboard.press("+");
		await page.keyboard.press("End");
		await expect(area(page)).toHaveCount(0);
		for (let i = 4; i >= 0; i--) {
			await page.keyboard.press("ControlOrMeta+z");
			await isTaken(page, [80 + i * 160, 80, 120, 120]);
			await expect(area(page)).toBeVisible();
		}
	});

	test("with Alt the arrows move the figure and not the area", async ({
		page,
	}) => {
		await drags(page, [296, 196], [336, 236]);
		await page.mouse.up();
		for (let i = 0; i < 4; i++) await page.keyboard.press("+");
		const [x, y] = await boxOf(page);
		await page.keyboard.press("Alt+ArrowRight");
		await page.keyboard.press("Alt+ArrowDown");
		const [left, top] = await boxOf(page);
		expect([left < x, top < y]).toEqual([true, true]);
		await isTaken(page, [1120, 720, 160, 160]);
	});

	test("Escape is the figure's own only while there is an area", async ({
		page,
	}) => {
		await page.evaluate(() => {
			document.addEventListener("keydown", ({ key }) => {
				document.title = `${document.title} ${key}`;
			});
		});
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await page.keyboard.press("Escape");
		await expect(area(page)).toHaveCount(0);
		expect(await page.title()).not.toContain("Escape");
		await page.keyboard.press("Escape");
		expect(await page.title()).toContain("Escape");
	});

	test("whoever comes to it with the keys sees a line round it", async ({
		page,
	}) => {
		const line = async () => [
			await colourAt(page, 0, 200),
			await colourAt(page, 1, 200),
		];
		await page.mouse.click(...(await at(page, 300, 200)));
		const before = await line();
		expect(before[0]).toEqual(before[1]);
		await page.keyboard.press("ArrowRight");
		// Black and white beside each other: one of them is seen on any picture.
		await expect.poll(line).toEqual([
			[255, 255, 255],
			[0, 0, 0],
		]);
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
		// What would be copied next has not been yet.
		await page.keyboard.press("ArrowRight");
		await expect(button(page, "Copy the area")).toBeVisible({ timeout: 500 });
		// From the other axis on, which is drawn from 1399 to 1401.
		await page.keyboard.press("0");
		await drags(page, [266, 366], [366, 400]);
		await page.mouse.up();
		await isTaken(page, [1000, 1400, 400, 136]);
		await page.keyboard.press("ControlOrMeta+c");
		await expect.poll(() => caught(page)).toEqual([400, 136, 51, 51, 51, 255]);
	});

	test("the last one is what the clipboard has, and one that takes long says so", async ({
		page,
	}) => {
		await opens(page);
		await page.evaluate(() => {
			const made = HTMLCanvasElement.prototype.toBlob;
			HTMLCanvasElement.prototype.toBlob = function (done, type) {
				// All of it is not there before the test wants it.
				if (this.width < 1000) return made.call(this, done, type);
				addEventListener("large", () => made.call(this, done, type), {
					once: true,
				});
			};
			navigator.clipboard.write = async ([item]) => {
				const image = await createImageBitmap(await item.getType("image/png"));
				document.title = `${document.title} ${image.width}`;
			};
		});
		const was = await page.title();
		await button(page, "Copy").click();
		await expect(button(page, "Copying…")).toBeVisible();
		await drags(page, [66, 200], [166, 300]);
		await page.mouse.up();
		await page.keyboard.press("ControlOrMeta+c");
		await expect(spoken(page)).toContainText("Area copied");
		await expect(button(page, "Copied")).toBeVisible();
		await page.evaluate(() => dispatchEvent(new Event("large")));
		await page.waitForTimeout(500);
		expect(await page.title()).toBe(`${was} 400`);
		await expect(spoken(page)).not.toContainText("Figure copied");
		expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
		// One that the system was still taking says nothing either.
		await page.evaluate(() => {
			navigator.clipboard.write = async ([item]) => {
				await item.getType("image/png");
				await new Promise((done) => setTimeout(done, 400));
			};
			setInterval(() => dispatchEvent(new Event("large")), 50);
		});
		await page.keyboard.press("Escape");
		await drags(page, [466, 300], [470, 340]);
		await page.mouse.up();
		await page.keyboard.press("ControlOrMeta+c");
		await page.waitForTimeout(200);
		await page.keyboard.press("Escape");
		const heard = (await spoken(page).textContent())?.match(/Area copied/g);
		await page.keyboard.press("ControlOrMeta+c");
		await expect(spoken(page)).toContainText("Figure copied");
		const now = (await spoken(page).textContent())?.match(/Area copied/g);
		expect(now?.length ?? 0).toBeLessThanOrEqual(heard?.length ?? 0);
	});

	test("one that is being written is not written over by the one before it", async ({
		page,
	}) => {
		await opens(page);
		await page.evaluate(() => {
			navigator.clipboard.write = async ([item]) => {
				const image = await createImageBitmap(await item.getType("image/png"));
				if (image.width > 1000) {
					document.title = "writes";
					await new Promise((done) =>
						addEventListener("written", done, { once: true }),
					);
				}
				document.title = `${image.width} is there`;
			};
		});
		await drags(page, [66, 200], [166, 300]);
		await page.mouse.up();
		await page.keyboard.press("Escape");
		await page.keyboard.press("ControlOrMeta+c");
		await expect(page).toHaveTitle("writes");
		await page.keyboard.press("ControlOrMeta+z");
		await page.keyboard.press("ControlOrMeta+c");
		await page.waitForTimeout(300);
		await page.evaluate(() => dispatchEvent(new Event("written")));
		await expect(spoken(page)).toContainText("Area copied");
		await page.waitForTimeout(100);
		expect(await page.title()).toBe("400 is there");
		await expect(spoken(page)).not.toContainText("Figure copied");
	});

	test("what is copied in another viewer, or as words, comes after what was still under way", async ({
		page,
	}) => {
		await opens(page);
		await page.evaluate(() => {
			const made = HTMLCanvasElement.prototype.toBlob;
			HTMLCanvasElement.prototype.toBlob = function (done, type) {
				if (this.width < 1000) return made.call(this, done, type);
				addEventListener("large", () => made.call(this, done, type), {
					once: true,
				});
			};
			navigator.clipboard.write = async ([item]) => {
				const image = await createImageBitmap(await item.getType("image/png"));
				document.title = `${document.title} ${image.width}`;
			};
		});
		const was = await page.title();
		await button(page, "Copy").click();
		await expect(button(page, "Copying…")).toBeVisible();
		await page.evaluate(() => window.figureDev?.shows("small"));
		await expect(figure(page)).not.toHaveAccessibleName(/2400 by 1600/);
		await button(page, "Copy").click();
		await expect(button(page, "Copied")).toBeVisible();
		await page.evaluate(() => dispatchEvent(new Event("large")));
		await page.waitForTimeout(300);
		const now = await page.title();
		expect(now).toMatch(new RegExp(`^${was} \\d+$`));
		// Words that somebody has marked anywhere.
		await page.evaluate(() => {
			window.figureDev?.shows("volcano");
			// The figure itself is made in the same way here.
			const makes = setInterval(() => dispatchEvent(new Event("large")), 20);
			Object.assign(window, { makes });
		});
		await expect(figure(page)).toHaveAccessibleName(/2400 by 1600/);
		await page.evaluate(() =>
			clearInterval((window as unknown as { makes: number }).makes),
		);
		await button(page, "Copy").click();
		await expect(button(page, "Copying…")).toBeVisible();
		await page.evaluate(() => {
			document.body.insertAdjacentHTML("beforeend", "<p id=other>A word</p>");
			const at = document.querySelector("#other");
			if (at) getSelection()?.selectAllChildren(at);
			document.execCommand("copy");
			dispatchEvent(new Event("large"));
		});
		await expect(button(page, "Copy")).toBeVisible();
		await page.waitForTimeout(200);
		expect(await page.title()).toBe(now);
		expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
	});

	test("one that is there at once does not say that it is under way", async ({
		page,
	}) => {
		await opens(page, "=small");
		await page.evaluate(() => {
			const names: (string | null)[] = [];
			Object.assign(window, { names });
			new MutationObserver(() => {
				for (const one of document.querySelectorAll("button"))
					names.push(one.getAttribute("aria-label"));
			}).observe(document.body, {
				attributes: true,
				childList: true,
				subtree: true,
			});
			navigator.clipboard.write = async ([item]) =>
				void (await item.getType("image/png"));
		});
		await button(page, "Copy").click();
		await expect(button(page, "Copied")).toBeVisible();
		const names = await page.evaluate(
			() => (window as unknown as { names: string[] }).names,
		);
		expect(names).toContain("Copied");
		expect(names).not.toContain("Copying…");
	});

	test("words that are marked over the figure are copied, and those elsewhere are not in the way", async ({
		page,
	}) => {
		await opens(page, "&file=changed");
		await catches(page);
		const marks = (what: string) =>
			page.evaluate((what) => {
				const at = document.querySelector(what);
				if (at) getSelection()?.selectAllChildren(at);
			}, what);
		await figure(page).focus();
		await marks("main p");
		await page.keyboard.press("ControlOrMeta+c");
		await page.waitForTimeout(300);
		expect(await caught(page)).toBeUndefined();
		await page.evaluate(() => {
			document.body.insertAdjacentHTML("beforeend", "<p id=other>A word</p>");
		});
		await marks("#other");
		await page.keyboard.press("ControlOrMeta+c");
		await expect
			.poll(async () => (await caught(page))?.slice(0, 2))
			.toEqual([2400, 1600]);
		// Whoever takes an area means that, and not the words from before.
		await marks("main p");
		await drags(page, [66, 200], [166, 300]);
		await page.mouse.up();
		await page.keyboard.press("ControlOrMeta+c");
		await expect
			.poll(async () => (await caught(page))?.slice(0, 2))
			.toEqual([400, 400]);
	});

	test("it is drawn at the size that the figure has, whatever the browser takes for it", async ({
		page,
	}) => {
		await page.goto(`${MODULES}/?figure`);
		const corner = await page.evaluate(async () => {
			const on = new OffscreenCanvas(10, 10);
			const draws = on.getContext("2d");
			if (!draws) return;
			draws.fillStyle = "#2f6db0";
			draws.fillRect(0, 0, 10, 10);
			const src = URL.createObjectURL(await on.convertToBlob());
			const { cut } = await import(`${"/src/viewers/figure"}/copy.ts`);
			const whole = { width: 20, height: 20 };
			const image = await createImageBitmap(
				await cut({ src, ...whole, isDrawn: false }, { x: 0, y: 0, ...whole }),
			);
			const seen = new OffscreenCanvas(20, 20).getContext("2d");
			seen?.drawImage(image, 0, 0);
			return [...(seen?.getImageData(19, 19, 1, 1).data ?? [])];
		});
		expect(corner).toEqual([47, 109, 176, 255]);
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

	test("what cannot be copied says why", async ({ page }) => {
		const says = (why: string) =>
			expect(page.locator("[data-sonner-toast]")).toContainText(
				`Not copied: ${why}`,
			);
		await opens(page, "=hostile");
		await button(page, "Copy").click();
		await says("the browser does not let parts of this drawing be read.");
		await opens(page);
		await page.evaluate(() => {
			HTMLCanvasElement.prototype.toBlob = (done) => done(null);
		});
		await button(page, "Copy").click();
		await says("it is too large. An area of it can be copied.");
	});
});

test.describe("read from its file", () => {
	test("it waits without a word at first, and then says what for", async ({
		page,
	}) => {
		await page.goto("/?figure&file=slow");
		await expect(seen(page, "Reading volcano.png…")).toBeVisible({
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
			seen(page, "The file is missing or cannot be read."),
		).toBeVisible({ timeout: 30_000 });
		await expect(spoken(page)).toContainText(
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
		await expect(seen(page, "Tried 2 times")).toBeVisible();
		await expect(again).toBeFocused();
	});

	test("one that is not a picture is not drawn as a broken one", async ({
		page,
	}) => {
		await page.goto("/?figure&file=broken");
		await expect(
			seen(page, "The file is damaged, or it is not a picture."),
		).toBeVisible({ timeout: 30_000 });
		await expect(picture(page)).toHaveCount(0);
	});

	test("what has to be known of its version stands over it", async ({
		page,
	}) => {
		await opens(page, "&file=changed");
		const changed = "The file has changed since it was added to the project.";
		await expect(seen(page, changed)).toBeVisible();
		await expect(spoken(page)).toContainText(changed);
		await opens(page, "&file=gone");
		await expect(
			seen(
				page,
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
		const pictures = of("img-src");
		// No more than it needs: what the window itself has made.
		expect(pictures).toBe("img-src 'self' blob:");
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

	test("a drawing that does not say how large it is has the size of its view box", async ({
		page,
	}) => {
		await opens(page, "=unsized");
		await expect(figure(page)).toHaveAccessibleName(
			"volcano.png, 620 by 380 pixels",
		);
		// Its left half is blue, also from near.
		const isHalf = async () => {
			const [x, y, width, height] = await boxOf(page);
			expect(await colourAt(page, x + width * 0.45, y + height * 0.45)).toEqual(
				[47, 109, 176],
			);
			expect(await colourAt(page, x + width * 0.6, y + 20)).toEqual([
				255, 255, 255,
			]);
		};
		await isHalf();
		await opens(page, "=bare");
		await expect(figure(page)).toHaveAccessibleName(
			"volcano.png, 300 by 150 pixels",
		);
	});

	test("the size that a drawing has of its own is left as it is, in any encoding", async ({
		page,
	}) => {
		await page.goto(`${MODULES}/?figure`);
		const sides = (head: string, encoding?: "latin1" | "utf16") =>
			page.evaluate(
				async ([head, encoding]) => {
					const { sized } = await import(`${"/src/viewers/figure"}/drawing.ts`);
					const text = `${head}<text>µ</text></svg>`;
					const codes = Array.from(text, (one) => one.charCodeAt(0));
					const bytes =
						encoding === "latin1"
							? Uint8Array.from(codes)
							: encoding === "utf16"
								? new Uint8Array(Uint16Array.from([0xfeff, ...codes]).buffer)
								: new TextEncoder().encode(text);
					const made = sized(bytes);
					if (made === bytes) return "as it was";
					// It is written anew in letters of its own: another name for them would be wrong.
					if (made.includes("encoding")) return "in two encodings";
					const root = new DOMParser().parseFromString(
						made,
						"image/svg+xml",
					).documentElement;
					return [
						root.getAttribute("width"),
						root.getAttribute("height"),
						root.textContent,
					].join(" ");
				},
				[head, encoding] as const,
			);
		const svg = (sides: string) =>
			`<svg xmlns="http://www.w3.org/2000/svg" ${sides}>`;
		const box = 'viewBox="0,0 62.5 38"';
		for (const own of [
			'width="8.5in" height="11in"',
			`width="3e2" height=" 20px " ${box}`,
		])
			expect(await sides(svg(own)), own).toBe("as it was");
		for (const none of [
			"",
			'width="0" height="0"',
			'width="100%"',
			'width="100%" height="100%"',
			'width="40"',
		])
			expect(await sides(svg(`${none} ${box}`)), none).toBe("62.5 38 µ");
		expect(await sides(svg('width="40"'))).toBe("40 150 µ");
		const named = '<?xml version="1.0" encoding="ISO-8859-1"?>';
		expect(await sides(named + svg(box), "latin1")).toBe("62.5 38 µ");
		expect(await sides(svg(box), "utf16")).toBe("62.5 38 µ");
		// What is no drawing stays what it is, and is told of where it is shown.
		expect(await sides("<svg><g>")).toBe("as it was");
	});

	test("pictures that are no longer shown are let go", async ({ page }) => {
		await page.addInitScript(() => {
			const live = new Set<string>();
			Object.assign(window, { live });
			const { createObjectURL: makes, revokeObjectURL: ends } = URL;
			URL.createObjectURL = (of: Blob) => {
				const made = makes.call(URL, of);
				live.add(made);
				return made;
			};
			URL.revokeObjectURL = (made) => {
				live.delete(made);
				ends.call(URL, made);
			};
		});
		const live = () =>
			page.evaluate(
				() => (window as unknown as { live: Set<string> }).live.size,
			);
		const shows = (names: (string | undefined)[]) =>
			page.evaluate((names) => {
				for (const [i, name] of names.entries())
					setTimeout(() => window.figureDev?.shows(name as "clear"), i * 15);
			}, names);
		await opens(page);
		await expect.poll(live).toBe(1);
		await shows(["clear", "lines", "small", "tall", "volcano"]);
		await expect(figure(page)).toHaveAccessibleName(/2400 by 1600/);
		await expect.poll(live).toBe(1);
		// Also where one comes at the very moment in which another one is chosen.
		for (let wait = 2; wait < 40; wait += 3)
			await page.evaluate(async (wait) => {
				window.figureDev?.shows("small");
				await new Promise((done) => setTimeout(done, wait));
				window.figureDev?.shows("lines");
				await new Promise((done) => setTimeout(done, wait));
			}, wait);
		await expect(figure(page)).toHaveAccessibleName(/620 by 380/);
		await expect.poll(live).toBe(1);
		// Left while another one is read.
		await shows(["clear", undefined]);
		await expect(picture(page)).toHaveCount(0);
		await expect.poll(live).toBe(0);
		await page.goto("/?figure&file=broken");
		await expect(seen(page, "The file is damaged")).toBeVisible({
			timeout: 30_000,
		});
		await expect.poll(live).toBe(0);
	});

	test("whoever is given another way to read keeps the picture, and reads the next one with that", async ({
		page,
	}) => {
		await opens(page);
		await page.evaluate(() => window.figureDev?.turns());
		await page.evaluate(() => {
			navigator.clipboard.write = async ([item]) =>
				void (await item.getType("image/png"));
		});
		await button(page, "Copy").click();
		await expect(button(page, "Copied")).toBeVisible();
		await page.evaluate(() => window.figureDev?.shows("small"));
		await expect(figure(page)).not.toHaveAccessibleName(/2400 by 1600/);
		const asked = await page.evaluate(() => window.figureDev?.asked);
		// React's strict mode reads twice at the beginning.
		expect(new Set(asked?.slice(0, -1))).toEqual(new Set([0]));
		expect(asked?.at(-1)).toBe(1);
	});

	test("its pixels are those that Studio counted, whatever the browser does", async ({
		page,
	}) => {
		await page.goto(`${MODULES}/?figure`);
		const size = await page.evaluate(async () => {
			const { pictureOf } = await import(
				`${"/src/viewers/figure"}/FigureFile.tsx`
			);
			const canvas = new OffscreenCanvas(40, 30);
			canvas.getContext("2d")?.fillRect(0, 0, 9, 9);
			const blob = await canvas.convertToBlob();
			const bytes = new Uint8Array(await blob.arrayBuffer());
			const { width, height } = await pictureOf({
				media_type: "image/png",
				width: 30,
				height: 40,
				data: btoa(String.fromCharCode(...bytes)),
				state: "current",
				notes: [],
			});
			return [width, height];
		});
		expect(size).toEqual([30, 40]);
	});

	test("an area of a larger one that stood there is none of this", async ({
		page,
	}) => {
		await opens(page);
		// Too far to the right, and too far down.
		for (const [x, y] of [
			[416, 30],
			[30, 266],
		]) {
			await page.evaluate(() => window.figureDev?.shows("volcano"));
			await expect(figure(page)).toHaveAccessibleName(/2400 by 1600/);
			await drags(page, [x, y], [x + 40, y + 40]);
			await page.mouse.up();
			await expect(button(page, "Copy the area")).toBeVisible();
			await page.evaluate(() => window.figureDev?.shows("lines"));
			await expect(figure(page)).toHaveAccessibleName(/620 by 380/);
			await expect(figure(page)).toHaveAccessibleDescription(/^Enter takes/);
			await expect(button(page, "Copy")).toBeVisible();
		}
	});

	test("its pixels are squares from near, and it is on paper also in the system's own colours", async ({
		page,
	}) => {
		await opens(page, "=small");
		const how = () =>
			picture(page).evaluate((one) => getComputedStyle(one).imageRendering);
		expect(await how()).toBe("auto");
		for (let i = 0; i < 9; i++) await button(page, "Zoom in").click();
		expect(await how()).toBe("pixelated");
		await page.emulateMedia({ forcedColors: "active", colorScheme: "dark" });
		await opens(page, "=clear");
		expect(await colourAt(page, 400, 30)).toEqual([255, 255, 255]);
	});
});

test.describe("the wheel and the tools", () => {
	test("a wheel that counts lines goes as far as one that counts pixels, and WebKit's pinch is followed from its beginning", async ({
		page,
	}) => {
		await opens(page);
		const sends = (what: string, more: object) =>
			figure(page).evaluate(
				(on, [what, more]) => {
					const box = on.getBoundingClientRect();
					const clientX = box.left + 316;
					const clientY = box.top + 216;
					on.dispatchEvent(
						what === "wheel"
							? new WheelEvent(what, {
									bubbles: true,
									cancelable: true,
									clientX,
									clientY,
									...more,
								})
							: Object.assign(
									new Event(what, { bubbles: true, cancelable: true }),
									{ clientX, clientY, ...more },
								),
					);
				},
				[what, more] as const,
			);
		const wide = async () => (await boxOf(page))[2];
		await sends("gesturestart", { scale: 1 });
		for (const scale of [1.5, 2, 2.5]) await sends("gesturechange", { scale });
		await expect.poll(wide).toBe(1500);
		// The next one begins anew.
		await sends("gesturestart", { scale: 1 });
		await sends("gesturechange", { scale: 1.2 });
		await expect.poll(wide).toBe(1800);
		const [, before] = await boxOf(page);
		await sends("wheel", { deltaY: 3, deltaMode: 1 });
		await expect.poll(async () => (await boxOf(page))[1]).toBe(before - 48);
	});

	test("a tool that is only a sign has its name in a tip", async ({ page }) => {
		await opens(page);
		await button(page, "Zoom in").hover();
		await expect(page.getByRole("tooltip")).toHaveText("Zoom in");
	});
});
