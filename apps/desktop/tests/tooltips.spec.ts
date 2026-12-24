import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	DEV,
	FIVE_WINDOWS,
	openShell,
	region,
	settle,
	toggle,
} from "./shell-page";

// A tooltip never takes a press (docs/design/design-system.md, section 8): it stays while the pointer is over it, and a press
// there goes to the control under it and closes the tooltip. The pointer moves in small steps, as a hand does: a jump to the
// target leaves the tooltip behind and finds nothing.

const tip = (page: Page) => page.locator('[data-slot="tooltip-content"]');

/** Until the element has stopped moving. */
const still = (el: Locator) =>
	el.evaluate((node) =>
		Promise.all(node.getAnimations().map((a) => a.finished.catch(() => null))),
	);

/** Rest on a trigger until its tooltip has opened and stopped moving. */
async function rest(page: Page, trigger: Locator) {
	const b = await trigger.boundingBox();
	if (!b) throw new Error("the trigger is not drawn");
	await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
	await expect(tip(page)).toBeVisible();
	await still(tip(page));
}

type Covered = { name: string; menu: boolean; x: number; y: number };

/** The controls the tooltip lies on, each with a point of it that the tooltip covers. They are marked, to know them again. */
async function covered(page: Page): Promise<Covered[]> {
	return page.evaluate(() => {
		const tip = document.querySelector('[data-slot="tooltip-content"]');
		if (!tip) return [];
		const b = tip.getBoundingClientRect();
		const found = new Map<Element, Covered>();
		for (let y = b.top + 2; y < b.bottom - 1; y += 3)
			for (let x = b.left + 2; x < b.right - 1; x += 3) {
				const under = document
					.elementsFromPoint(x, y)
					.find((el) => !el.closest("[data-radix-popper-content-wrapper]"));
				const control = under?.closest(
					'button, input, textarea, a[href], [role="separator"][tabindex], [role="tab"]',
				);
				if (!control || found.has(control)) continue;
				control.setAttribute("data-covered", String(found.size));
				found.set(control, {
					name: control.getAttribute("aria-label") ?? control.textContent ?? "",
					menu: control.getAttribute("aria-haspopup") === "menu",
					x,
					y,
				});
			}
		return [...found.values()];
	});
}

/** From where the pointer is, step by step to the point; the tooltip is still there; press; the control under it had it. */
async function pressThrough(page: Page, at: Covered, index: number) {
	await page.mouse.move(at.x, at.y, { steps: 25 });
	await expect(
		tip(page),
		`it stays while the pointer is over it`,
	).toBeVisible();
	await page.evaluate(() => {
		const had: string[] = [];
		for (const type of ["pointerdown", "click"])
			window.addEventListener(
				type,
				(event) =>
					had.push(
						`${type} ${(event.target as Element).closest("[data-covered]")?.getAttribute("data-covered")}`,
					),
				{ capture: true },
			);
		Object.assign(window, { had });
	});
	await page.mouse.down();
	await expect(tip(page), `the press closes it`).toHaveCount(0);
	await page.mouse.up();
	const had = await page.evaluate(
		() => (window as unknown as { had: string[] }).had,
	);
	expect(had[0], `the press on ${at.name}`).toBe(`pointerdown ${index}`);
	// A button with a menu opens it at the press, and the menu has the page from then on: no click reaches the button.
	if (at.menu) await expect(page.getByRole("menu")).toBeVisible();
	else expect(had[1], `the click on ${at.name}`).toBe(`click ${index}`);
}

test.describe("in the shell", () => {
	test.use({ baseURL: DEV });

	test("the agent panel's menu opens on the first click, through the tooltip of a toggle above it", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const menu = page.getByRole("button", { name: "Agent panel menu" });
		await rest(page, toggle(page, "agent"));
		expect((await covered(page)).map((c) => c.name)).toContain(
			"Agent panel menu",
		);
		const b = await menu.boundingBox();
		if (!b) throw new Error("the menu's button is not drawn");
		await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, {
			steps: 25,
		});
		await page.mouse.down();
		await page.mouse.up();
		await expect(
			page.getByRole("menu", { name: "Agent panel menu" }),
		).toBeVisible();
		await expect(tip(page)).toHaveCount(0);
	});

	test("focus that a closing sheet or menu hands back opens no tooltip; focus that a key brings does", async ({
		page,
	}) => {
		/** Longer than a tooltip takes to open. */
		const later = () => page.waitForTimeout(700);
		for (const [width, height, open] of [
			[960, 1080, "rail"],
			[720, 900, "toggle"],
		] as const) {
			await openShell(page, { width, height });
			const opener =
				open === "rail"
					? page.getByRole("button", { name: "Explorer", exact: true })
					: toggle(page, "sidebar");
			for (const how of ["the scrim", "the close button", "Escape"]) {
				await opener.click();
				await settle(page);
				await expect(region(page, "sidebar")).toBeVisible();
				if (how === "the scrim") await page.mouse.click(width - 40, height / 2);
				else if (how === "Escape") await page.keyboard.press("Escape");
				else await page.getByRole("button", { name: "Close sidebar" }).click();
				await expect(region(page, "sidebar")).toBeHidden();
				await page.mouse.move(width / 2, height / 2, { steps: 5 });
				await expect(opener).toBeFocused();
				await later();
				await expect(tip(page), `${open}, ${how}`).toHaveCount(0);
			}
			// The person's own step to the button, with a key, shows its name.
			await page.keyboard.press("Tab");
			await page.keyboard.press("Shift+Tab");
			await expect(opener).toBeFocused();
			const name = open === "rail" ? "Explorer" : "Sidebar";
			await expect(tip(page).filter({ hasText: name })).toBeVisible();
		}
	});

	test("F6 is a person's own step: the button it lands on shows its name", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 1080 });
		for (let i = 0; i < 6; i++) {
			await page.keyboard.press("F6");
			if (
				await page
					.locator("[data-rail-view]")
					.first()
					.evaluate((el) => el === document.activeElement)
			)
				break;
		}
		await expect(tip(page)).toHaveText("Explorer");
	});

	for (const { width, height } of FIVE_WINDOWS)
		test(`at ${width} × ${height}, a tooltip keeps 8 px from the window's edge`, async ({
			page,
		}) => {
			await openShell(page, { width, height });
			for (const trigger of await page
				.locator("[data-toggle], [data-rail-view]")
				.all()) {
				if (!(await trigger.isVisible())) continue;
				await rest(page, trigger);
				const b = await tip(page).boundingBox();
				if (!b) throw new Error("no tooltip");
				const gaps = [b.x, b.y, width - b.x - b.width, height - b.y - b.height];
				// It is placed on a whole pixel, and is not a whole number of them wide.
				expect(
					Math.round(Math.min(...gaps)),
					`${await trigger.getAttribute("aria-label")} at ${width}`,
				).toBeGreaterThanOrEqual(8);
				await page.mouse.move(width / 2, height / 2, { steps: 5 });
				await expect(tip(page)).toHaveCount(0);
			}
		});

	for (const { width, height, band } of FIVE_WINDOWS)
		test(`at ${width} × ${height}, whatever a tooltip lies on has the press`, async ({
			page,
		}) => {
			test.slow();
			// What the last press did (a region opened, the inspector closed) is not carried over.
			await page.addInitScript(() => localStorage.clear());
			const open = async () => {
				await openShell(page, { width, height });
				if (band !== "narrow") {
					await toggle(page, "inspector").click();
					await expect(region(page, "inspector")).toBeVisible();
				}
				await page.mouse.move(width / 2, height / 2);
				await expect(tip(page)).toHaveCount(0);
			};
			await open();
			const triggers = page.locator("[data-toggle], [data-rail-view]");
			const count = await triggers.count();
			let pressed = 0;
			for (let i = 0; i < count; i++) {
				await rest(page, triggers.nth(i));
				const under = await covered(page);
				for (let n = 0; n < under.length; n++) {
					if (pressed > 0 || n > 0) {
						await open();
						await rest(page, triggers.nth(i));
						await covered(page);
					}
					await pressThrough(page, under[n], n);
					pressed++;
				}
				await open();
			}
			// At every window some tooltip lies on something, or this has tested nothing.
			expect(pressed).toBeGreaterThan(0);
		});

	test("it stays under the pointer, and goes when the pointer leaves it or Escape is pressed", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		for (const leave of ["the pointer", "Escape"]) {
			await rest(page, toggle(page, "dock"));
			const b = await tip(page).boundingBox();
			if (!b) throw new Error("no tooltip");
			// Round inside it, and it is still there after longer than it takes to open or to close.
			for (const [x, y] of [
				[0.1, 0.5],
				[0.9, 0.8],
				[0.5, 0.2],
			]) {
				await page.mouse.move(b.x + b.width * x, b.y + b.height * y, {
					steps: 10,
				});
				await page.waitForTimeout(200);
				await expect(tip(page)).toContainText("Dock");
			}
			if (leave === "Escape") await page.keyboard.press("Escape");
			else await page.mouse.move(b.x - 60, b.y + 200, { steps: 15 });
			await expect(tip(page)).toHaveCount(0);
			await page.mouse.move(600, 500);
		}
	});
});

test("in a dialog the press goes through it too", async ({ page }) => {
	await page.goto(`${DEV}/?kit`);
	await page
		.getByRole("button", { name: "Open dialog" })
		.click({ timeout: 30_000 });
	const dialog = page.getByRole("dialog", { name: "Stop job #12?" });
	await expect(dialog).toBeVisible();
	await still(dialog);
	await rest(page, dialog.getByRole("button", { name: "Stop job" }));
	const under = await covered(page);
	const at = under.findIndex((c) => c.name === "Keep running");
	expect(at).toBeGreaterThanOrEqual(0);
	await pressThrough(page, under[at], at);
	// That button closes the dialog.
	await expect(dialog).toHaveCount(0);
});

test("on version 1's pages the press goes through it too", async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto("/");
	await page
		.getByRole("button", { name: /collapse sidebar/i })
		.click({ timeout: 30_000 });
	await expect(
		page.getByRole("button", { name: /expand sidebar/i }),
	).toBeVisible();
	await settle(page);
	// The names of a folded sidebar's pages open to the right, over the page.
	const links = page.locator("nav li button");
	let pressed = 0;
	for (let i = 0; i < (await links.count()) && pressed === 0; i++) {
		await rest(page, links.nth(i));
		const under = await covered(page);
		if (under.length > 0) {
			await pressThrough(page, under[0], 0);
			pressed++;
		} else {
			await page.mouse.move(700, 780, { steps: 12 });
			await expect(tip(page)).toHaveCount(0);
		}
	}
	expect(pressed).toBe(1);
});
