// A double click is one act (docs/design/design-system.md, section 8, "Pointer"): its second click does nothing on a toggle, on
// the rail, or where the first one opened or closed a sheet. The clicks are sent as a mouse sends them, the second with the
// system's count of 2; two clicks further apart than the system's double-click time both have a count of 1.
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	DEV,
	layoutKey,
	openShell,
	region,
	settle,
	storedLayout,
	toggle,
} from "./shell-page";

test.use({ baseURL: DEV });

/** How long after the first click the second one comes, in ms: quick, ordinary, and near the limit of most systems. */
const GAPS = [40, 160, 420];

async function middle(target: Locator) {
	const b = await target.boundingBox();
	if (!b) throw new Error("it is not drawn");
	return [b.x + b.width / 2, b.y + b.height / 2] as const;
}

/** Two clicks at one place. `count` is what the system says of the second: 2 in a double click, 1 for a click of its own. */
async function clicks(
	page: Page,
	at: readonly [number, number],
	gap: number,
	count = 2,
) {
	await page.mouse.move(...at);
	await page.mouse.down();
	await page.mouse.up();
	await page.waitForTimeout(gap);
	await page.mouse.down({ clickCount: count });
	await page.mouse.up({ clickCount: count });
	await settle(page);
}

const explorer = (page: Page) =>
	page.getByRole("button", { name: "Explorer", exact: true });
const search = (page: Page) =>
	page.getByRole("button", { name: "Search", exact: true }).first();

for (const gap of GAPS)
	test.describe(`a double click with ${gap} ms between its clicks`, () => {
		test("opens and closes with the toggles as one click does", async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860 });
			for (const name of ["sidebar", "dock", "inspector", "agent"] as const) {
				const el = toggle(page, name);
				for (const _ of [1, 2]) {
					const was = await el.getAttribute("aria-pressed");
					await clicks(page, await middle(el), gap);
					await expect(el).toHaveAttribute(
						"aria-pressed",
						was === "true" ? "false" : "true",
					);
				}
			}
		});

		test("on the rail, beside the canvas: opens the sidebar, changes its view, closes it", async ({
			page,
		}) => {
			await openShell(page, {
				width: 1360,
				height: 860,
				stored: { [layoutKey("alpha")]: { version: 1, sidebarOpen: false } },
			});
			await clicks(page, await middle(explorer(page)), gap);
			await expect(region(page, "sidebar")).toBeVisible();
			await clicks(page, await middle(search(page)), gap);
			await expect(region(page, "sidebar")).toBeVisible();
			await expect(page.getByLabel("Search the project")).toBeVisible();
			await clicks(page, await middle(search(page)), gap);
			await expect(region(page, "sidebar")).toBeHidden();
		});

		for (const [width, height] of [
			[960, 1080],
			[900, 640],
			[720, 900],
		])
			test(`on the rail at ${width} × ${height}: the sheet opens, and stays`, async ({
				page,
			}) => {
				await openShell(page, { width, height });
				await clicks(page, await middle(explorer(page)), gap);
				await expect(region(page, "sidebar")).toBeVisible();
				// A click of its own closes it.
				await explorer(page).click();
				await expect(region(page, "sidebar")).toBeHidden();
			});

		for (const width of [720, 600])
			test(`on the inspector's toggle at ${width}: the second click lands in the sheet that comes in under it, and does nothing there`, async ({
				page,
			}) => {
				await openShell(page, { width, height: 900 });
				const at = await middle(toggle(page, "inspector"));
				await clicks(page, at, gap);
				await expect(region(page, "inspector")).toBeVisible();
				await expect(page.getByRole("menu")).toHaveCount(0);
				// What lies there now is a control of the sheet, and the next press of its own reaches it.
				const under = await page.evaluate(
					([x, y]) =>
						document
							.elementFromPoint(x, y)
							?.closest("button")
							?.getAttribute("aria-label"),
					at,
				);
				expect(under).toBe("Close inspector");
				await page.mouse.click(...at);
				await expect(region(page, "inspector")).toBeHidden();
			});

		test("on what closes a sheet: the second click does not reach what was behind it", async ({
			page,
		}) => {
			await openShell(page, { width: 960, height: 700 });
			const control = page.getByRole("button", { name: "Reset layout" });
			const at = await middle(control);
			await page.evaluate(() => {
				const w = window as unknown as { reached: string[] };
				w.reached = [];
				for (const type of ["pointerdown", "mousedown", "click", "dblclick"])
					document.addEventListener(type, (event) => {
						const el = (event.target as Element).closest("button");
						if (el?.textContent === "Reset layout") w.reached.push(type);
					});
			});
			await explorer(page).click();
			await settle(page);
			await page.keyboard.press("Tab");
			// The scrim lies over the viewer's toolbar, beside the sheet.
			await clicks(page, at, gap);
			await expect(region(page, "sidebar")).toBeHidden();
			expect(
				await page.evaluate(
					() => (window as unknown as { reached: string[] }).reached,
				),
			).toEqual([]);
			await page.mouse.click(...at);
			expect(
				await page.evaluate(
					() => (window as unknown as { reached: string[] }).reached,
				),
			).toEqual(["pointerdown", "mousedown", "click"]);
		});
	});

test("two clicks further apart than a double click both count", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	for (const name of ["sidebar", "dock", "inspector", "agent"] as const) {
		const was = await toggle(page, name).getAttribute("aria-pressed");
		await clicks(page, await middle(toggle(page, name)), 100, 1);
		await expect(toggle(page, name)).toHaveAttribute(
			"aria-pressed",
			String(was),
		);
	}
	await clicks(page, await middle(explorer(page)), 100, 1);
	await expect(region(page, "sidebar")).toBeVisible();
	// In a sheet: the first opens it, the second closes it.
	await openShell(page, { width: 720, height: 900 });
	await clicks(page, await middle(toggle(page, "inspector")), 300, 1);
	await expect(region(page, "inspector")).toBeHidden();
});

test("a menu's button in a sheet that has just opened opens its menu at the first press of its own", async ({
	page,
}) => {
	await openShell(page, { width: 720, height: 900 });
	await toggle(page, "inspector").click();
	await settle(page);
	const at = await middle(page.getByRole("button", { name: "Inspector menu" }));
	await page.mouse.move(...at);
	// At the press, as every menu, and not at the click.
	await page.mouse.down();
	await expect(page.getByRole("menu")).toBeVisible();
	await page.mouse.up();
	await expect(page.getByRole("menu")).toBeVisible();
});

test("the keyboard and assistive technology send no count, and every press of theirs counts", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await toggle(page, "sidebar").focus();
	for (const pressed of ["false", "true", "false"]) {
		await page.keyboard.press("Enter");
		await expect(toggle(page, "sidebar")).toHaveAttribute(
			"aria-pressed",
			pressed,
		);
	}
	await explorer(page).focus();
	for (const visible of [true, false, true]) {
		await page.keyboard.press("Space");
		expect(await region(page, "sidebar").isVisible()).toBe(visible);
	}
	// What a screen reader's press or a voice command does.
	for (const visible of [false, true]) {
		await explorer(page).evaluate((el) => (el as HTMLElement).click());
		expect(await region(page, "sidebar").isVisible()).toBe(visible);
	}
	expect((await storedLayout(page))?.sidebarOpen).toBe(true);
	// In a sheet as well.
	await openShell(page, { width: 720, height: 900 });
	await toggle(page, "sidebar").focus();
	await page.keyboard.press("Enter");
	await expect(region(page, "sidebar")).toBeVisible();
	await page.getByRole("button", { name: "Close sidebar" }).focus();
	await page.keyboard.press("Enter");
	await expect(region(page, "sidebar")).toBeHidden();
});
