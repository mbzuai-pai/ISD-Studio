import { expect, test } from "@playwright/test";
import {
	FIVE_WINDOWS,
	MOD,
	openShell,
	region,
	settle,
	THEMES,
	toggle,
} from "../tests/shell-page";

// The frame of the workspace shell at /?shell, at the five windows of docs/design/design-system.md section 4 and in both
// themes, written to shots/shell/. Each window is shown as it opens and with what can be open, open: the inspector and the dock
// where the layout has room for them, a sheet and the other half of the Canvas | Agent switch below 1180 and 868 px. Run with
// `npm run shots`; the folder is git-ignored.

for (const w of FIVE_WINDOWS) {
	for (const theme of THEMES) {
		const stem = `shots/shell/${w.width}x${w.height}-${theme}`;

		test(`${w.width} × ${w.height}, ${theme} theme`, async ({ page }) => {
			const problems: string[] = [];
			page.on("console", (m) => {
				if (m.type() === "error" || m.type() === "warning")
					problems.push(`${m.type()}: ${m.text().slice(0, 200)}`);
			});
			page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
			await openShell(page, { ...w, theme });
			await page.evaluate(() => document.fonts.ready);
			await settle(page);
			await page.screenshot({
				path: `${stem}-1-opened.png`,
				animations: "disabled",
			});

			if (w.band === "wide") {
				await toggle(page, "inspector").click();
				await toggle(page, "dock").click();
				await expect(region(page, "dock")).toBeVisible();
			} else if (w.band === "medium") {
				await toggle(page, "sidebar").click();
				await expect(
					page.getByRole("dialog", { name: "Sidebar" }),
				).toBeVisible();
				await toggle(page, "dock").click();
			} else {
				await page.keyboard.press(`${MOD}+Shift+A`);
				await expect(page.locator("[data-shell]")).toHaveAttribute(
					"data-main",
					"agent",
				);
			}
			await settle(page);
			await page.screenshot({
				path: `${stem}-2-more-open.png`,
				animations: "disabled",
			});
			// A page with an error in its console is not a frame to review.
			expect(problems).toEqual([]);
		});
	}
}
