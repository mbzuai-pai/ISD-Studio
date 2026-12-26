// A double click is one act (docs/design/design-system.md, section 8, "Pointer"): its second click counts only on the thing the
// first one hit, and never on a toggle. The clicks are sent as a mouse sends them, the second with the
// system's count of 2; two clicks further apart than the system's double-click time both have a count of 1.
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	DEV,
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

/** From now on, what of a press reaches the button with this text. */
const recordOn = (page: Page, text: string) =>
	page.evaluate((text) => {
		const w = window as unknown as { reached: string[] };
		w.reached = [];
		for (const type of ["pointerdown", "mousedown", "click", "dblclick"])
			document.addEventListener(type, (event) => {
				const el = (event.target as Element).closest("button");
				if (el?.textContent === text) w.reached.push(type);
			});
	}, text);
const reached = (page: Page) =>
	page.evaluate(() => (window as unknown as { reached: string[] }).reached);

const row = (page: Page) =>
	page.getByRole("button", { name: "Resource 2, 26 nt", exact: true });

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

		for (const [width, height] of [
			[960, 1080],
			[900, 640],
			[720, 900],
		])
			test(`on the sidebar's toggle at ${width} × ${height}: the sheet opens, and stays`, async ({
				page,
			}) => {
				await openShell(page, { width, height });
				const at = await middle(toggle(page, "sidebar"));
				await clicks(page, at, gap);
				await expect(region(page, "sidebar")).toBeVisible();
				// The toggle stays under the pointer: a click of its own closes it.
				await page.mouse.click(...at);
				await expect(region(page, "sidebar")).toBeHidden();
			});

		for (const [word, opens] of [
			["agent-state", "agent"],
			["running-jobs", "dock"],
		] as const)
			test(`on what the title row tells (${word}): the region opens, and what comes in under the pointer does nothing`, async ({
				page,
			}) => {
				await openShell(page, { width: 1360, height: 860 });
				await toggle(page, "agent").click();
				await settle(page);
				await clicks(
					page,
					await middle(page.locator(`[data-slot="${word}"]`)),
					gap,
				);
				await expect(region(page, opens)).toBeVisible();
				await expect(page.getByRole("menu")).toHaveCount(0);
			});

		test("on Search in the sidebar: the palette opens, and stays", async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860 });
			await clicks(
				page,
				await middle(
					region(page, "sidebar").getByRole("button", { name: "Search" }),
				),
				gap,
			);
			await expect(page.getByRole("dialog")).toBeVisible();
		});

		for (const width of [720, 600])
			test(`on the inspector's toggle at ${width}: the second click lands in the sheet that comes in under it, and does nothing there`, async ({
				page,
			}) => {
				await openShell(page, { width, height: 900 });
				const at = await middle(toggle(page, "inspector"));
				await recordOn(page, "Stand-in inspector control");
				await clicks(page, at, gap);
				await expect(region(page, "inspector")).toBeVisible();
				await expect(page.getByRole("menu")).toHaveCount(0);
				expect(await reached(page)).toEqual([]);
				// What lies there now is a control of the sheet, and the next press of its own reaches it.
				const under = await page.evaluate(
					([x, y]) =>
						document.elementFromPoint(x, y)?.closest("button")?.textContent,
					at,
				);
				expect(under).toBe("Stand-in inspector control");
				await page.mouse.click(...at);
				expect(await reached(page)).toEqual([
					"pointerdown",
					"mousedown",
					"click",
				]);
			});

		test("on the inspector's close button beside the viewer: the second click does not reach what the viewer has there", async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860 });
			await toggle(page, "inspector").click();
			// The viewer has a control where the inspector's close button is, and it comes to lie there when the inspector goes.
			const close = page.getByRole("button", { name: "Close inspector" });
			const at = await middle(close);
			await recordOn(page, "Stand-in viewer control");
			await page.evaluate(([x, y]) => {
				const control = [...document.querySelectorAll("button")].find(
					(el) => el.textContent === "Stand-in viewer control",
				);
				Object.assign(control?.style ?? {}, {
					position: "fixed",
					left: `${x - 60}px`,
					top: `${y - 10}px`,
					zIndex: "0",
				});
			}, at);
			await clicks(page, at, gap);
			await expect(region(page, "inspector")).toBeHidden();
			expect(await reached(page)).toEqual([]);
			await page.mouse.click(...at);
			expect(await reached(page)).toEqual([
				"pointerdown",
				"mousedown",
				"click",
			]);
		});

		test("where the first click brings a menu's button under the pointer: its menu stays shut, and opens at the next press", async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860 });
			const reset = page.getByRole("button", { name: "Reset layout" });
			const at = await middle(reset);
			await reset.evaluate((el, [x, y]) => {
				el.addEventListener("click", () => {
					const menu = document.querySelector<HTMLElement>(
						'[aria-label="Agent panel menu"]',
					);
					Object.assign(menu?.style ?? {}, {
						position: "fixed",
						left: `${x - 14}px`,
						top: `${y - 14}px`,
						zIndex: "99",
					});
				});
			}, at);
			await clicks(page, at, gap);
			await expect(page.getByRole("menu")).toHaveCount(0);
			await page.mouse.down();
			await expect(page.getByRole("menu")).toBeVisible();
			await page.mouse.up();
		});

		test("on one row it is a double click like any other", async ({ page }) => {
			await openShell(page, { width: 1360, height: 860 });
			const at = await middle(row(page));
			// A row that is in view already: its words are the same before the first click and after it.
			await row(page).click();
			await page.waitForTimeout(600);
			await recordOn(page, "Resource 2in view");
			await clicks(page, at, gap);
			expect(await reached(page)).toEqual([
				...["pointerdown", "mousedown", "click"],
				...["pointerdown", "mousedown", "click", "dblclick"],
			]);
		});

		test("on a row in a sheet: the resource opens, and the second click does nothing in the viewer", async ({
			page,
		}) => {
			await openShell(page, { width: 960, height: 1080 });
			await toggle(page, "sidebar").click();
			await settle(page);
			await page.evaluate(() => {
				const w = window as unknown as { reached: string[] };
				w.reached = [];
				for (const type of ["mousedown", "click", "dblclick"])
					document
						.querySelector('[data-region="canvas"]')
						?.addEventListener(type, () => w.reached.push(type));
			});
			await clicks(page, await middle(row(page)), gap);
			await expect(page.locator("body")).toHaveAttribute(
				"data-opened",
				"Resource 2",
			);
			await expect(region(page, "sidebar")).toBeHidden();
			expect(await reached(page)).toEqual([]);
		});

		test("on what closes a sheet: the second click does not reach what was behind it", async ({
			page,
		}) => {
			await openShell(page, { width: 960, height: 700 });
			const control = page.getByRole("button", { name: "Reset layout" });
			const at = await middle(control);
			await recordOn(page, "Reset layout");
			await toggle(page, "sidebar").click();
			await settle(page);
			await page.keyboard.press("Tab");
			// The scrim lies over the viewer's bar, beside the sheet.
			await clicks(page, at, gap);
			await expect(region(page, "sidebar")).toBeHidden();
			expect(await reached(page)).toEqual([]);
			await page.mouse.click(...at);
			expect(await reached(page)).toEqual([
				"pointerdown",
				"mousedown",
				"click",
			]);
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
	// In a sheet: the first opens it, the second closes it.
	await openShell(page, { width: 720, height: 900 });
	await clicks(page, await middle(toggle(page, "sidebar")), 300, 1);
	await expect(region(page, "sidebar")).toBeHidden();
	// Where a sheet comes in over the toggle, the second is for what lies there now.
	await recordOn(page, "Stand-in inspector control");
	await clicks(page, await middle(toggle(page, "inspector")), 300, 1);
	await expect(region(page, "inspector")).toBeVisible();
	expect(await reached(page)).toEqual(["pointerdown", "mousedown", "click"]);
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
	// What a screen reader's press or a voice command does.
	for (const visible of [true, false, true]) {
		await toggle(page, "sidebar").evaluate((el) => (el as HTMLElement).click());
		expect(await region(page, "sidebar").isVisible()).toBe(visible);
	}
	expect((await storedLayout(page))?.sidebarOpen).toBe(true);
	// In a sheet as well.
	await openShell(page, { width: 720, height: 900 });
	await toggle(page, "inspector").focus();
	await page.keyboard.press("Enter");
	await expect(region(page, "inspector")).toBeVisible();
	await page.getByRole("button", { name: "Close inspector" }).focus();
	await page.keyboard.press("Enter");
	await expect(region(page, "inspector")).toBeHidden();
});
