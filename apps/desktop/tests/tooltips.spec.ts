import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	actAs,
	DEV,
	FIVE_WINDOWS,
	layoutKey,
	MOD,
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

/** Where the pointer last came to rest. */
const rested = new WeakMap<Page, { x: number; y: number }>();

/** Rest on a trigger until its tooltip has opened and stopped moving. */
async function rest(page: Page, trigger: Locator) {
	// A row far down in a list is under what lies below the list until it is scrolled to.
	await trigger.scrollIntoViewIfNeeded();
	const b = await trigger.boundingBox();
	if (!b) throw new Error("the trigger is not drawn");
	const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
	await page.mouse.move(x - 4, y, { steps: 12 });
	// A hand slows down before it rests: more than one move of it is over the button.
	await page.mouse.move(x, y, { steps: 3 });
	rested.set(page, { x, y });
	await expect(
		tip(page),
		`${await trigger.getAttribute("aria-label")}`,
	).toBeVisible();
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
					// A tab has a menu too, by the right button: a press selects it.
					menu:
						control.getAttribute("aria-haspopup") === "menu" &&
						control.getAttribute("role") !== "tab",
					x,
					y,
				});
			}
		return [...found.values()];
	});
}

/**
 * From where the pointer rests to the tooltip, the short way, and on it step by step to the point; the tooltip is still there;
 * press; the control under it had it. Straight to a far point the way could lead over the next control, whose tooltip comes then.
 */
async function pressThrough(page: Page, at: Covered, index: number) {
	const [b, from] = [await tip(page).boundingBox(), rested.get(page)];
	if (!b || !from) throw new Error("no tooltip");
	const near = (v: number, low: number, size: number) =>
		Math.min(Math.max(v, low + 2), low + size - 2);
	await page.mouse.move(
		near(from.x, b.x, b.width),
		near(from.y, b.y, b.height),
		{ steps: 10 },
	);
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

	test("the agent panel's menu, under a toggle whose tooltip is open, opens on the first click", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const menu = page.getByRole("button", { name: "Agent panel menu" });
		await rest(page, toggle(page, "agent"));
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

	test("focus that a closing sheet hands back opens no tooltip; focus that a key brings does", async ({
		page,
	}) => {
		for (const [width, height] of [
			[960, 1080],
			[720, 900],
		]) {
			await openShell(page, {
				width,
				height,
				stored: { [layoutKey("alpha")]: { version: 1, main: "agent" } },
			});
			const opener = page.getByRole("button", { name: "Agent panel menu" });
			for (const how of ["the scrim", "the toggle", "Escape"]) {
				await opener.focus();
				await page.keyboard.press(`${MOD}+B`);
				await settle(page);
				await expect(region(page, "sidebar")).toBeVisible();
				if (how === "the scrim") await page.mouse.click(width - 40, height / 2);
				else if (how === "Escape") await page.keyboard.press("Escape");
				else await toggle(page, "sidebar").click();
				await expect(region(page, "sidebar")).toBeHidden();
				await page.mouse.move(width / 2, height / 2, { steps: 5 });
				await expect(opener).toBeFocused();
				// Longer than a tooltip takes to open.
				await page.waitForTimeout(700);
				await expect(tip(page), `${width}, ${how}`).toHaveCount(0);
			}
			// The person's own step to the button, with a key, shows its name.
			await page.keyboard.press("Tab");
			await page.keyboard.press("Shift+Tab");
			await expect(opener).toBeFocused();
			await expect(
				tip(page).filter({ hasText: "Agent panel menu" }),
			).toBeVisible();
		}
	});

	test("F6 is a person's own step: the button it lands on shows its name", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 1080 });
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		await page.keyboard.press("F6");
		await expect(toggle(page, "sidebar")).toBeFocused();
		await expect(tip(page)).toContainText("Sidebar");
	});

	// The rows: what is open, and the regions whose own buttons are looked at.
	const OTHER = "with the keys of Windows and Linux";
	const LOOKS: [
		look: string,
		{ width: number; height: number },
		stored: object,
	][] = [
		...FIVE_WINDOWS.flatMap(({ width, height, band }) => {
			const window = { width, height };
			if (band === "narrow")
				return [
					["as it opens", window, {}],
					["Agent", window, {}],
				] as [string, typeof window, object][];
			const all = { dockOpen: true, inspectorOpen: true };
			return [
				["all open", window, all],
				["agent panel closed", window, { ...all, agentOpen: false }],
			] as [string, typeof window, object][];
		}),
		["the smallest window", { width: 640, height: 512 }, {}],
		// "Ctrl+B" is wider than "⌘B".
		...[1360, 720, 640].map(
			(width) =>
				[OTHER, { width, height: 860 }, {}] as [
					string,
					{ width: number; height: number },
					object,
				],
		),
	];
	for (const [look, { width, height }, stored] of LOOKS)
		test(`at ${width} × ${height}, ${look}: every button without a word has a tooltip with its name and its key, and no small button lies under it`, async ({
			page,
		}) => {
			test.slow();
			if (look === OTHER) await actAs(page, "other");
			await openShell(page, {
				width,
				height,
				stored: { [layoutKey("alpha")]: { version: 1, ...stored } },
			});
			if (look === "Agent")
				await page
					.getByRole("group", { name: "Canvas or agent" })
					.getByRole("button", { name: /^Agent/ })
					.click();
			// Of the sidebar's rows, which are alike, the first two; the tab strip has the names of its tabs in its own way.
			const buttons = page
				.locator(
					"[data-shell] button:visible:not([data-slot=tab-strip] *):not(li:nth-child(n + 3) *)",
				)
				.filter({ hasNotText: /\S/ });
			const count = await buttons.count();
			// Below 868 px: the toggles of the sidebar, the lower panel and the inspector, or the agent panel's menu.
			expect(count).toBeGreaterThanOrEqual(3);
			for (let i = 0; i < count; i++) {
				const button = buttons.nth(i);
				const name = (await button.getAttribute("aria-label")) ?? "no name";
				await rest(page, button);
				await expect(tip(page)).toHaveCount(1);
				const text = tip(page).locator("> span");
				await expect(text.first(), name).toHaveText(name);
				const keys = await button.getAttribute("aria-keyshortcuts");
				await expect(tip(page).locator("kbd"), name).toHaveCount(keys ? 1 : 0);
				const under = await tip(page).evaluate((el) => {
					const b = el.getBoundingClientRect();
					return [...document.querySelectorAll("button")]
						.filter((other) => {
							const c = other.getBoundingClientRect();
							return (
								// What lies in the turns goes under the title row and away again as they scroll.
								!other.closest("[role=log]") &&
								// The close mark of a tab and the menu of a row are not there to see until they are pointed at.
								other.checkVisibility({ opacityProperty: true }) &&
								c.width > 0 &&
								c.width < 40 &&
								c.left < b.right &&
								c.right > b.left &&
								c.top < b.bottom &&
								c.bottom > b.top
							);
						})
						.map((other) => other.getAttribute("aria-label"));
				});
				expect(under, `under the tooltip of ${name}`).toEqual([]);
			}
		});

	test("the pointer that goes on to the next toggle and rests there reads that one's name, at whatever height it crosses", async ({
		page,
	}) => {
		test.slow();
		await openShell(page, { width: 1360, height: 860 });
		const names = {
			sidebar: "Sidebar",
			dock: "Terminal, Jobs, History",
			agent: "Agent panel",
		} as const;
		const at = async (which: keyof typeof names) => {
			const b = await toggle(page, which).boundingBox();
			if (!b) throw new Error("the toggle is not drawn");
			return b;
		};
		for (const share of [0.15, 0.5, 0.85])
			for (const [from, to] of [
				["agent", "dock"],
				["dock", "sidebar"],
				["sidebar", "dock"],
				["dock", "agent"],
			] as const) {
				await rest(page, toggle(page, from));
				await expect(tip(page)).toContainText(names[from]);
				const [a, b] = [await at(from), await at(to)];
				await page.mouse.move(a.x + a.width / 2, a.y + a.height * share);
				await page.mouse.move(b.x + b.width / 2, b.y + b.height * share, {
					steps: 25,
				});
				// It slows down before it rests, as a hand does: the way leads over the running jobs, which have a tooltip too.
				await page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height * share);
				await expect(tip(page)).toHaveCount(1);
				await expect(tip(page), `${from} to ${to}`).toContainText(names[to]);
				await page.mouse.move(600, 500, { steps: 5 });
				await expect(tip(page)).toHaveCount(0);
			}
	});

	test("a pointer that is flicked to the next toggle and stops there reads that one's name", async ({
		page,
	}) => {
		test.slow();
		await openShell(page, { width: 1360, height: 860 });
		const names = {
			sidebar: "Sidebar",
			dock: "Terminal, Jobs, History",
			agent: "Agent panel",
		} as const;
		for (const [from, to] of [
			["agent", "dock"],
			["dock", "agent"],
			["dock", "sidebar"],
			["sidebar", "dock"],
			["agent", "sidebar"],
			["sidebar", "agent"],
		] as const) {
			await rest(page, toggle(page, from));
			await expect(tip(page)).toContainText(names[from]);
			const b = await toggle(page, to).boundingBox();
			if (!b) throw new Error("the toggle is not drawn");
			const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
			// A fast hand, or a page that was busy: there in one step, one more small one, and no other.
			await page.mouse.move(x, y);
			await page.mouse.move(x + 1, y);
			await expect(tip(page), `${from} to ${to}`).toContainText(names[to]);
			await expect(tip(page)).toHaveCount(1);
			await page.mouse.move(600, 500, { steps: 5 });
			await expect(tip(page)).toHaveCount(0);
		}
	});

	for (const act of ["a press", "Escape"])
		test(`${act} right after the pointer was flicked to the next toggle leaves no tooltip there`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860 });
			await rest(page, toggle(page, "agent"));
			const b = await toggle(page, "dock").boundingBox();
			if (!b) throw new Error("the toggle is not drawn");
			const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
			await page.mouse.move(x, y);
			await page.mouse.move(x + 1, y);
			if (act === "Escape") await page.keyboard.press("Escape");
			else {
				await page.mouse.down();
				await page.mouse.up();
			}
			// Longer than it takes to show the name where a pointer rests.
			await page.waitForTimeout(400);
			await expect(tip(page)).toHaveCount(0);
			if (act === "Escape") return;
			// Who pressed the button knows it, and a hand is never quite still.
			await page.mouse.move(x - 2, y + 1, { steps: 3 });
			await page.waitForTimeout(500);
			await expect(tip(page)).toHaveCount(0);
		});

	for (const act of ["a press", "Escape"])
		test(`${act} sends away a name that took over from another one, and it stays away while the pointer is on the button`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860 });
			await rest(page, toggle(page, "agent"));
			const b = await toggle(page, "dock").boundingBox();
			if (!b) throw new Error("the toggle is not drawn");
			const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
			await page.mouse.move(x, y);
			await page.mouse.move(x + 1, y);
			await expect(tip(page)).toContainText("Terminal, Jobs, History");
			if (act === "Escape") await page.keyboard.press("Escape");
			else {
				await page.mouse.down();
				await page.mouse.up();
			}
			await expect(tip(page)).toHaveCount(0);
			// A hand is never quite still.
			await page.mouse.move(x - 2, y + 1, { steps: 3 });
			await page.waitForTimeout(500);
			await expect(tip(page)).toHaveCount(0);
			// It is there again when the pointer comes again.
			await page.mouse.move(600, 500, { steps: 5 });
			await rest(page, toggle(page, "dock"));
			await expect(tip(page)).toContainText("Terminal, Jobs, History");
		});

	test("a button that a shortcut brought to a pointer at rest shows its name when the hand moves a little, whatever was typed meanwhile", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const close = page.getByRole("button", { name: "Close lower panel" });
		if (!(await close.isVisible())) await page.keyboard.press(`${MOD}+J`);
		const b = await close.boundingBox();
		if (!b) throw new Error("the button is not drawn");
		const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
		await page.keyboard.press(`${MOD}+J`);
		await expect(close).toBeHidden();
		await page.mouse.move(x, y, { steps: 5 });
		await page.keyboard.press(`${MOD}+J`);
		await expect(close).toBeVisible();
		// Until the browser has told the page what is under the pointer now.
		await expect
			.poll(() => close.evaluate((el) => el.matches(":hover")))
			.toBe(true);
		await page.keyboard.type("a longer line");
		await expect(tip(page)).toHaveCount(0);
		await page.mouse.move(x - 2, y + 1, { steps: 3 });
		await expect(tip(page)).toContainText("Close lower panel");
	});

	test("a toggle that the pointer was flicked to while the person typed shows its name when the hand moves a little", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await rest(page, toggle(page, "agent"));
		const b = await toggle(page, "dock").boundingBox();
		if (!b) throw new Error("the toggle is not drawn");
		const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
		await page.mouse.move(x, y);
		await page.mouse.move(x + 1, y);
		await page.keyboard.type("a longer line", { delay: 20 });
		await page.mouse.move(x - 2, y + 1, { steps: 3 });
		await expect(tip(page)).toContainText("Terminal, Jobs, History");
	});

	for (const { width, height } of FIVE_WINDOWS)
		test(`at ${width} × ${height}, a tooltip keeps 8 px from the window's edge`, async ({
			page,
		}) => {
			await openShell(page, { width, height });
			for (const trigger of await page.locator("[data-toggle]").all()) {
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
			const triggers = page.locator("[data-toggle]");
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
		// With no turn yet: nothing lies under it that has a tooltip of its own.
		await openShell(page, { width: 1360, height: 860, agent: "idle" });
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
				await expect(tip(page)).toContainText("Terminal, Jobs, History");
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
