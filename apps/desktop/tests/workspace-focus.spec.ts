// Focus never falls to the page (docs/design/design-system.md, section 8), and where it goes when what held it goes: the nine
// cases of the review of the regions, the two ways to show Agent below 868 px with a sheet open, and the keys that move focus
// somewhere it should not go. Where the pointer is not the point, a test uses the keyboard alone.
import { expect, type Page, test } from "@playwright/test";
import {
	DEV,
	layoutKey,
	MOD,
	openShell,
	region,
	resizeTo,
	settle,
	toggle,
} from "./shell-page";

test.use({ baseURL: DEV });

/** Where focus is: the region it is in, a name for the element, and whether the element is drawn. */
async function where(page: Page) {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === document.body || el === document.documentElement)
			return { page: true, region: null, name: "", drawn: false };
		const drawn =
			el.getClientRects().length > 0 &&
			!el.closest("[hidden], [inert]") &&
			getComputedStyle(el).visibility !== "hidden";
		return {
			page: false,
			region: el.closest<HTMLElement>("[data-region]")?.dataset.region ?? null,
			name:
				el.getAttribute("aria-label") ??
				el.getAttribute("placeholder") ??
				el.textContent?.trim().slice(0, 40) ??
				"",
			drawn,
		};
	});
}

/** Focus is on a control that is drawn, in the region named, the moment the frame has had two frames to settle. */
async function expectFocusIn(page: Page, name: string | null) {
	await expect
		.poll(
			async () => {
				const at = await where(page);
				return at.page || !at.drawn ? "the page" : at.region;
			},
			{ message: `focus is in ${name ?? "a region"}` },
		)
		.toBe(name ?? (await where(page)).region);
}

/** Focus is not on the page and not on something that is not drawn. */
async function expectFocusNotLost(page: Page) {
	await expect
		.poll(async () => {
			const at = await where(page);
			return at.page ? "the page" : at.drawn ? "drawn" : "not drawn";
		})
		.toBe("drawn");
}

const focusFirstIn = (page: Page, name: string) =>
	region(page, name as never)
		.locator(
			'button:not([disabled]), input, [tabindex="0"], a[href], [role="tab"]',
		)
		.first()
		.focus();

/** The person clicks on nothing: a part of the status bar that has no control. */
async function clickOnNothing(page: Page) {
	const bar = await region(page, "status").boundingBox();
	if (!bar) throw new Error("no status bar");
	await page.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
	expect((await where(page)).page).toBe(true);
}

const menuOf = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });

test.describe("focus is never left on the page, nor on a control that is no longer drawn", () => {
	test("1. a sidebar sheet is open at 1000 px with the sidebar stored closed, and the window grows to 1300", async ({
		page,
	}) => {
		await openShell(page, {
			width: 1000,
			height: 800,
			stored: {
				[layoutKey("alpha")]: { version: 1, sidebarOpen: false },
			},
		});
		await page.keyboard.press(`${MOD}+B`);
		await settle(page);
		await expect(region(page, "sidebar")).toBeVisible();
		expect((await where(page)).region).toBe("sidebar");
		await resizeTo(page, 1300, 800);
		await expect(region(page, "sidebar")).toBeHidden();
		await expectFocusNotLost(page);
	});

	for (const name of ["inspector", "dock"] as const)
		test(`2. the ${name}'s sheet is open at 700 px with the ${name} stored closed, and the window grows to 1000`, async ({
			page,
		}) => {
			await openShell(page, { width: 700, height: 800 });
			await toggle(page, name).first().click();
			await settle(page);
			await expect(region(page, name)).toBeVisible();
			await expect(region(page, name)).toBeVisible();
			await focusFirstIn(page, name);
			expect((await where(page)).region).toBe(name);
			await resizeTo(page, 1000, 800);
			await expect(region(page, name)).toBeHidden();
			await expectFocusNotLost(page);
		});

	test("3. focus is on the docked sidebar's menu at 1300 px, and the window shrinks to 1000", async ({
		page,
	}) => {
		await openShell(page, { width: 1300, height: 800 });
		await menuOf(page, "Sidebar menu").focus();
		expect((await where(page)).region).toBe("sidebar");
		await resizeTo(page, 1000, 800);
		await expect(region(page, "sidebar")).toBeHidden();
		await expectFocusNotLost(page);
	});

	test("4. focus is in the agent panel's composer at 1000 px, and the window shrinks to 700 with Canvas shown", async ({
		page,
	}) => {
		await openShell(page, { width: 1000, height: 800 });
		await page.getByLabel("Stand-in composer").focus();
		expect((await where(page)).region).toBe("agent");
		await resizeTo(page, 700, 800);
		await expect(region(page, "agent")).toBeHidden();
		await expectFocusNotLost(page);
		expect((await where(page)).region).toBe("canvas");
	});

	test("5. below 868 px, focus in the canvas and Mod+Shift+A: focus lands in the agent panel, as F6 would", async ({
		page,
	}) => {
		await openShell(page, { width: 700, height: 800 });
		await page.locator('[data-region="canvas"] button').first().focus();
		expect((await where(page)).region).toBe("canvas");
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(region(page, "agent")).toBeVisible();
		await expectFocusIn(page, "agent");
		// And back again: the canvas, the way it was.
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(region(page, "canvas")).toBeVisible();
		await expectFocusIn(page, "canvas");
	});

	test("6a. the top bar's menu is open at 500 px and the window grows to 760: the menu is gone with its button", async ({
		page,
	}) => {
		await openShell(page, { width: 500, height: 800 });
		await menuOf(page, "Menu").click();
		await expect(page.getByRole("menu")).toBeVisible();
		await resizeTo(page, 760, 800);
		await expect(menuOf(page, "Menu")).toBeHidden();
		await expect(page.getByRole("menu")).toHaveCount(0);
		await expectFocusNotLost(page);
	});

	test("6b. the status bar's More is open at 330 px and the window grows to 1400: the menu is gone with its button", async ({
		page,
	}) => {
		await openShell(page, { width: 330, height: 800 });
		await menuOf(page, "More").click();
		await expect(page.getByRole("menu", { name: "More" })).toBeVisible();
		await resizeTo(page, 1400, 800);
		await expect(menuOf(page, "More")).toHaveCount(0);
		await expect(page.getByRole("menu")).toHaveCount(0);
		await expectFocusNotLost(page);
	});

	test("7. the sidebar's menu is open at 1300 px and the window shrinks to 1000: the menu closes with its button", async ({
		page,
	}) => {
		await openShell(page, { width: 1300, height: 800 });
		await menuOf(page, "Sidebar menu").click();
		await expect(page.getByRole("menu")).toBeVisible();
		await resizeTo(page, 1000, 800);
		await expect(menuOf(page, "Sidebar menu")).toBeHidden();
		await expect(page.getByRole("menu")).toHaveCount(0);
		await expectFocusNotLost(page);
	});

	test("8. a sheet opened by its key with nothing focused, then Escape: focus does not return to the page", async ({
		page,
	}) => {
		await openShell(page, { width: 1000, height: 800 });
		expect((await where(page)).page).toBe(true);
		await page.keyboard.press(`${MOD}+B`);
		await settle(page);
		await expect(region(page, "sidebar")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(region(page, "sidebar")).toBeHidden();
		await expectFocusNotLost(page);
		expect((await where(page)).region).toBe("canvas");
	});

	test("9. a region's views are taken away while focus is in it", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+J`);
		await expect(region(page, "dock")).toBeVisible();
		await focusFirstIn(page, "dock");
		expect((await where(page)).region).toBe("dock");
		await page.evaluate(() => window.shellDev?.hide("dock"));
		await expect(region(page, "dock")).toHaveCount(0);
		await expectFocusNotLost(page);
	});

	test("a person who clicks on nothing leaves focus on the page, and nothing takes it back", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.getByLabel("Stand-in composer").focus();
		await clickOnNothing(page);
		await resizeTo(page, 1300, 800);
		await resizeTo(page, 1000, 800);
		expect((await where(page)).page).toBe(true);
	});
});

test.describe("showing Agent below 868 px with a sheet of the canvas open", () => {
	test("by its key from inside the dock's sheet: the sheet is shut, no scrim is left, focus is in the agent panel", async ({
		page,
	}) => {
		await openShell(page, { width: 600, height: 800 });
		await page.keyboard.press(`${MOD}+J`);
		await settle(page);
		await expect(region(page, "dock")).toBeVisible();
		await focusFirstIn(page, "dock");
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(region(page, "agent")).toBeVisible();
		await expect(page.locator("[data-slot=scrim]")).toHaveCount(0);
		await expectFocusIn(page, "agent");
		// The panel is usable: the composer takes a click and text.
		await page.getByLabel("Stand-in composer").click();
		await page.keyboard.type("hello");
		await expect(page.getByLabel("Stand-in composer")).toHaveValue("hello");
	});

	test("by the Agent half of the switch with the inspector's sheet open: the sheet is shut, no scrim is left, the composer works", async ({
		page,
	}) => {
		await openShell(page, { width: 600, height: 800 });
		await page.locator('[data-tab-group] [data-toggle="inspector"]').click();
		await settle(page);
		await expect(region(page, "inspector")).toBeVisible();
		await page
			.getByRole("group", { name: "Canvas or agent" })
			.getByRole("button", { name: /^Agent/ })
			.click();
		await expect(region(page, "agent")).toBeVisible();
		await expect(page.locator("[data-slot=scrim]")).toHaveCount(0);
		await expectFocusIn(page, "agent");
		await page.getByLabel("Stand-in composer").click();
		await page.keyboard.type("hello");
		await expect(page.getByLabel("Stand-in composer")).toHaveValue("hello");
		// Back to the canvas: the inspector is shut, as it was left.
		await page
			.getByRole("group", { name: "Canvas or agent" })
			.getByRole("button", { name: /^Canvas/ })
			.click();
		await expect(region(page, "canvas")).toBeVisible();
		await expect(region(page, "inspector")).toBeHidden();
	});
});

test.describe("where focus stays and where it lands", () => {
	test("Escape pressed in a terminal goes to the terminal and the sheet stays open; the sheet's close button and the dock's toggle still shut it", async ({
		page,
	}) => {
		await openShell(page, { width: 700, height: 800 });
		await toggle(page, "dock").first().click();
		await settle(page);
		await expect(region(page, "dock")).toBeVisible();
		await page.getByRole("tab", { name: "Stand-in tab" }).click();
		const terminal = page.getByLabel("Stand-in terminal");
		await terminal.focus();
		await page.keyboard.press("Escape");
		await expect(region(page, "dock")).toBeVisible();
		await expect(terminal).toBeFocused();
		// Another control in the sheet: Escape shuts it, as always.
		await page.getByRole("button", { name: "Close dock" }).focus();
		await page.keyboard.press("Escape");
		await expect(region(page, "dock")).toBeHidden();
		// And its close button works with the pointer.
		await toggle(page, "dock").first().click();
		await expect(region(page, "dock")).toBeVisible();
		await page.getByRole("button", { name: "Close dock" }).click();
		await expect(region(page, "dock")).toBeHidden();
	});

	test("Mod+I closes the inspector over the viewer from elsewhere, and focus stays where the person is typing", async ({
		page,
	}) => {
		await openShell(page, {
			width: 1280,
			height: 800,
			stored: { [layoutKey("alpha")]: { version: 1, sidebarView: "search" } },
		});
		const search = page.getByLabel("Search the project");
		await search.focus();
		await page.keyboard.type("Match 1");
		await page.keyboard.press(`${MOD}+I`);
		await expect(region(page, "inspector")).toBeVisible();
		// It lies over the viewer's body, and then it takes focus.
		await expect(region(page, "inspector")).toHaveAttribute(
			"data-over",
			"true",
		);
		await expect.poll(async () => (await where(page)).region).toBe("inspector");
		// The person goes back to the field and closes it by its key.
		await search.focus();
		await page.keyboard.press(`${MOD}+I`);
		await expect(region(page, "inspector")).toBeHidden();
		await expect(search).toBeFocused();
		await expect(search).toHaveValue("Match 1");
	});

	test("Mod+I from inside the inspector that lies over the viewer hands focus to its toggle", async ({
		page,
	}) => {
		await openShell(page, { width: 1280, height: 800 });
		await page.keyboard.press(`${MOD}+I`);
		await expect.poll(async () => (await where(page)).region).toBe("inspector");
		await page.keyboard.press(`${MOD}+I`);
		await expect(region(page, "inspector")).toBeHidden();
		await expect(
			page.locator('[data-tab-group] [data-toggle="inspector"]'),
		).toBeFocused();
	});

	test("a sheet that is always a sheet keeps where the list was scrolled to, and the last control used in it", async ({
		page,
	}) => {
		await openShell(page, { width: 1000, height: 600 });
		const body = region(page, "sidebar").locator("[data-region-body]");
		await page.getByRole("button", { name: "Explorer", exact: true }).click();
		await settle(page);
		await expect(region(page, "sidebar")).toBeVisible();
		const rows = region(page, "sidebar").getByRole("button", {
			name: /^Resource/,
		});
		// Use the control at the top of the list, then scroll it out of view: landing on it would scroll the body back.
		const row = rows.first();
		await row.focus();
		await body.evaluate((el) => {
			el.scrollTop = 120;
		});
		const at = await body.evaluate((el) => el.scrollTop);
		expect(at).toBe(120);
		await page.keyboard.press("Escape");
		await expect(region(page, "sidebar")).toBeHidden();
		await page.getByRole("button", { name: "Explorer", exact: true }).click();
		await settle(page);
		await expect(region(page, "sidebar")).toBeVisible();
		expect(await body.evaluate((el) => el.scrollTop)).toBe(at);
		await expect(row).toBeFocused();
	});

	test("Escape pressed elsewhere does not close the inspector that lies over the viewer", async ({
		page,
	}) => {
		await openShell(page, { width: 1280, height: 800 });
		await page.keyboard.press(`${MOD}+I`);
		await expect(region(page, "inspector")).toBeVisible();
		await page
			.getByRole("button", { name: "Sidebar menu", exact: true })
			.focus();
		await page.keyboard.press("Escape");
		await expect(region(page, "inspector")).toBeVisible();
		// From inside it, Escape closes it and focus goes to the toggle that opened it.
		await region(page, "inspector").locator("button").first().focus();
		await page.keyboard.press("Escape");
		await expect(region(page, "inspector")).toBeHidden();
		await expect(
			page.locator('[data-tab-group] [data-toggle="inspector"]'),
		).toBeFocused();
	});
});

test.describe("focus is looked for again where nothing tells the frame that it went", () => {
	test("a control that is hidden while it has focus, with no resize and no render: focus goes to the canvas", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const composer = page.getByLabel("Stand-in composer");
		await composer.focus();
		expect((await where(page)).region).toBe("agent");
		await composer.evaluate((el) => {
			(el as HTMLElement).hidden = true;
		});
		await expectFocusNotLost(page);
		expect((await where(page)).region).toBe("canvas");
	});

	// WebKit, which the desktop app runs in on macOS, does not tell the page (no `focusout`) when a focused control is removed.
	// These run in Chromium with those events held back from the page.
	test.describe("in an engine that fires no focusout when a focused control goes", () => {
		test.beforeEach(async ({ page }) => {
			await page.addInitScript(() => {
				window.addEventListener(
					"focusout",
					(event) => {
						if (!event.relatedTarget) event.stopImmediatePropagation();
					},
					true,
				);
			});
		});

		test("1. a sheet that its window takes away", async ({ page }) => {
			await openShell(page, {
				width: 1000,
				height: 800,
				stored: { [layoutKey("alpha")]: { version: 1, sidebarOpen: false } },
			});
			await page.keyboard.press(`${MOD}+B`);
			await settle(page);
			expect((await where(page)).region).toBe("sidebar");
			await resizeTo(page, 1300, 800);
			await expect(region(page, "sidebar")).toBeHidden();
			await expectFocusNotLost(page);
		});

		test("4. the agent panel that goes with the window", async ({ page }) => {
			await openShell(page, { width: 1000, height: 800 });
			await page.getByLabel("Stand-in composer").focus();
			await resizeTo(page, 700, 800);
			await expectFocusNotLost(page);
			expect((await where(page)).region).toBe("canvas");
		});

		test("6b. the status bar's More is open at 330 px and the window grows to 1400", async ({
			page,
		}) => {
			await openShell(page, { width: 330, height: 800 });
			await menuOf(page, "More").click();
			await expect(page.getByRole("menu", { name: "More" })).toBeVisible();
			await resizeTo(page, 1400, 800);
			await expect(menuOf(page, "More")).toHaveCount(0);
			await expectFocusNotLost(page);
		});

		test("9. a region's views are taken away while focus is in it", async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860 });
			await page.keyboard.press(`${MOD}+J`);
			await expect(region(page, "dock")).toBeVisible();
			await focusFirstIn(page, "dock");
			await page.evaluate(() => window.shellDev?.hide("dock"));
			await expect(region(page, "dock")).toHaveCount(0);
			await expectFocusNotLost(page);
		});
	});
});
