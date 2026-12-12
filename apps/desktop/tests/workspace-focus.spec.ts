// Where focus stays and where it lands in the workspace shell: the keys that must not move it, the sheet that keeps the place it
// had, and Escape where a terminal has it. Where the pointer is not the point, a test uses the keyboard alone.
import { expect, type Page, test } from "@playwright/test";
import {
	DEV,
	layoutKey,
	MOD,
	openShell,
	region,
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
		// Use a control well down the list, then scroll further.
		await body.evaluate((el) => {
			el.scrollTop = 120;
		});
		const row = rows.nth(6);
		await row.focus();
		const at = await body.evaluate((el) => el.scrollTop);
		expect(at).toBeGreaterThan(0);
		await page.keyboard.press("Escape");
		await expect(region(page, "sidebar")).toBeHidden();
		await page.getByRole("button", { name: "Explorer", exact: true }).click();
		await settle(page);
		await expect(region(page, "sidebar")).toBeVisible();
		expect(await body.evaluate((el) => el.scrollTop)).toBe(at);
		await expect(row).toBeFocused();
	});
});
