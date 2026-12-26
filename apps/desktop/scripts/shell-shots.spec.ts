import { expect, test } from "@playwright/test";
import {
	MOD,
	openShell,
	region,
	settle,
	THEMES,
	toggle,
} from "../tests/shell-page";

// The frame of the workspace shell at /?shell, at six windows from the default down to a phone's width and in both themes, written
// to shots/shell/. Each window is shown as it opens and with what can be open, open: the inspector and the lower panel where the
// layout has room for them, the sidebar over the window and the other half of the Canvas | Agent switch below 1180 and 868 px. Run
// with `npm run shots`; the folder is git-ignored.
const WINDOWS = [
	{ width: 1440, height: 900, band: "wide" },
	{ width: 1360, height: 860, band: "wide" },
	{ width: 1100, height: 760, band: "medium" },
	{ width: 960, height: 700, band: "medium" },
	{ width: 720, height: 450, band: "narrow" },
	{ width: 560, height: 640, band: "narrow" },
] as const;

for (const w of WINDOWS) {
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
				await toggle(page, "dock").click();
				await toggle(page, "sidebar").click();
				await expect(
					page.getByRole("dialog", { name: "Project" }),
				).toBeVisible();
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
