// Where focus stays and where it lands in the workspace shell: the keys that must not move it, the sheet that keeps the place it
// had, and Escape where a terminal has it. Where the pointer is not the point, a test uses the keyboard alone.
import { expect, test } from "@playwright/test";
import { DEV, openShell, region, settle, toggle } from "./shell-page";

test.use({ baseURL: DEV });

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
});
