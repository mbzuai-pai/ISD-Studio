import { expect, test } from "@playwright/test";

test("the built frontend opens the workspace", async ({ page }) => {
	await page.goto("/");
	await expect(page).toHaveTitle("ISD Studio");
	await expect(page.getByRole("heading", { name: "ISD Studio" })).toBeVisible();
});
