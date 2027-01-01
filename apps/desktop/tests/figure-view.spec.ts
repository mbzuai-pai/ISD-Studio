// The figure viewer on its development page (docs/design/design-system.md, section 6, "Viewers").
import { expect, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";

// The figure, 2400 by 1600 pixels, is shown at a quarter of its size: 600 by 400 in a pane of 632 by 432, 16 from each side.
test.use({ baseURL: DEV, viewport: { width: 664, height: 508 } });

const figure = (page: Page) => page.locator("[data-slot=figure]");
const picture = (page: Page) => figure(page).locator("img");
const area = (page: Page) => page.locator("[data-slot=area]");
const size = (page: Page) => page.locator("[data-slot=area-size]");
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

	test("a drag takes an area, in the figure's own pixels, and its size stands at it", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await expect(size(page)).toHaveText("400 × 400");
		// Nobody is told before it is done.
		await expect(spoken(page)).toHaveText("");
		await page.mouse.up();
		await expect(spoken(page)).toHaveText(
			"Area of 400 by 400 pixels, 400 from the left and 200 from the top",
		);
		expect(await boxOf(page, area)).toEqual([116, 66, 100, 100]);
	});

	test("its corners and sides change it, and what lies between moves it", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await drags(page, [216, 166], [266, 141]);
		await page.mouse.up();
		await expect(size(page)).toHaveText("600 × 300");
		await drags(page, [116, 100], [91, 300]);
		await page.mouse.up();
		await expect(size(page)).toHaveText("700 × 300");
		await drags(page, [180, 100], [190, 110]);
		await page.mouse.up();
		await expect(size(page)).toHaveText("700 × 300");
		expect(await boxOf(page, area)).toEqual([101, 76, 175, 75]);
		// With Shift a new one can begin within it.
		await page.keyboard.down("Shift");
		await drags(page, [130, 90], [180, 130]);
		await page.mouse.up();
		await page.keyboard.up("Shift");
		await expect(size(page)).toHaveText("200 × 160");
	});

	test("a press beside it lets it go, and so does Escape; one on it does nothing", async ({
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
		await draws();
		await page.keyboard.press("Escape");
		await expect(area(page)).toHaveCount(0);
		// A hand that shakes takes none.
		await drags(page, [300, 300], [302, 302]);
		await page.mouse.up();
		await expect(area(page)).toHaveCount(0);
	});

	test("Escape while it is drawn brings back the one before", async ({
		page,
	}) => {
		await drags(page, [116, 66], [216, 166]);
		await page.mouse.up();
		await drags(page, [300, 200], [400, 350]);
		await expect(size(page)).toHaveText("400 × 600");
		await page.keyboard.press("Escape");
		await expect(size(page)).toHaveText("400 × 400");
		await page.mouse.move(...(await at(page, 420, 380)));
		await page.mouse.up();
		await expect(size(page)).toHaveText("400 × 400");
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
		await button(page, "Fit").click();
		expect(await boxOf(page)).toEqual([16, 16, 600, 400]);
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

	test("an area goes on beyond the edge of the pane, and its size goes out of sight with its corner", async ({
		page,
	}) => {
		for (let i = 0; i < 6; i++) await button(page, "Zoom in").click();
		await drags(page, [300, 200], [660, 200]);
		const before = (await boxOf(page))[0];
		await expect
			.poll(async () => (await boxOf(page))[0])
			.toBeLessThan(before - 50);
		// The area grows with that, though the pointer lies still.
		expect((await boxOf(page, area))[2]).toBeGreaterThan(360 + 30);
		await page.mouse.move(...(await at(page, 500, 300)));
		await page.mouse.up();
		await expect(size(page)).toBeVisible();
		const [, , width] = await boxOf(page, area);
		expect(width).toBeGreaterThan(250);
		await page.mouse.wheel(-400, -400);
		await expect(size(page)).toHaveCount(0);
		await expect(area(page)).toBeVisible();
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
		await expect(size(page)).toHaveText("1264 × 864");
		const [x, y, width, height] = await boxOf(page, area);
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowUp");
		expect(await boxOf(page, area)).toEqual([x + 8, y - 8, width, height]);
		await page.keyboard.press("Shift+ArrowLeft");
		await page.keyboard.press("Shift+ArrowDown");
		expect(await boxOf(page, area)).toEqual([
			x + 8,
			y - 8,
			width - 8,
			height + 8,
		]);
		await expect(spoken(page)).toContainText(
			"Area of 1232 by 896 pixels, 600 from the left and 336 from the top",
		);
		// Once more Enter leaves it as it is.
		await page.keyboard.press("Enter");
		await expect(size(page)).toHaveText("1232 × 896");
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
		expect((await boxOf(page))[0]).toBe(-59 - 40);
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
		for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
		const [x, , width] = await boxOf(page, area);
		expect(x + width).toBe(632 - 16);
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
		await expect(size(page)).toHaveText("400 × 400");
		await figure(page).focus();
		await page.keyboard.press("ControlOrMeta+c");
		await expect.poll(() => caught(page)).toEqual([400, 400, 51, 51, 51, 255]);
		await expect(spoken(page)).toContainText("Area copied");
	});

	test("one without a ground of its own keeps none, and one of lines is large enough to print", async ({
		page,
	}) => {
		await opens(page, "=clear");
		await catches(page);
		await button(page, "Copy").click();
		await expect.poll(() => caught(page)).toEqual([2400, 1600, 0, 0, 0, 0]);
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
			"Not copied: The window is not in front.",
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
		await expect(picture(page)).toBeVisible();
	});

	test("one that was not read says why, and can be read again", async ({
		page,
	}) => {
		await page.goto("/?figure&file=refused");
		await expect(
			page.getByText("The file is missing or cannot be read."),
		).toBeVisible({ timeout: 30_000 });
		await button(page, "Read it again").click();
		await expect(picture(page)).toBeVisible();
	});

	test("one that is no picture is not drawn as a broken one", async ({
		page,
	}) => {
		await page.goto("/?figure&file=broken");
		await expect(
			page.getByText("The file is damaged, or it is no picture."),
		).toBeVisible({ timeout: 30_000 });
		await expect(picture(page)).toHaveCount(0);
	});

	test("what has to be known of its version stands over it", async ({
		page,
	}) => {
		await opens(page, "&file=changed");
		await expect(
			page.getByText("The file has changed since it was registered."),
		).toBeVisible();
		await opens(page, "&file=gone");
		await expect(
			page.getByText(
				"This is the figure as it is now: the version that was asked for is no longer there.",
			),
		).toBeVisible();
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
