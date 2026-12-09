import { writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

// The Compare page in every state of the development preview, written to shots/<viewport>/ as 40–53. Runs with
// `npm run shots` (testMatch picks up this folder). The demo's "Probe benchmark" project holds the comparisons, whose
// results the fixture recorded from the runtime (scripts/record_comparisons.py).

async function shot(page: Page, name: string, fullPage = true) {
	// Filling fields can scroll the window; start every capture at the top.
	await page.evaluate(() => window.scrollTo(0, 0));
	await page.evaluate(() => document.fonts.ready);
	await page.waitForTimeout(250);
	await page.screenshot({
		path: `shots/${test.info().project.name}/${name}.png`,
		fullPage,
		animations: "disabled",
	});
}

async function openJob(page: Page, id: number) {
	await page.getByRole("button", { name: "Jobs", exact: true }).click();
	await page
		.getByRole("row", { name: new RegExp(`#${id}\\b`) })
		.getByRole("button", { name: "Open in Compare" })
		.click();
	await expect(page.getByText(`Job #${id}`, { exact: false })).toBeVisible();
}

test("capture the Compare page", async ({ page }) => {
	const problems = new Set<string>();
	page.on("console", (m) => {
		if (m.type() === "error" || m.type() === "warning")
			problems.add(`${m.type()}: ${m.text().slice(0, 300)}`);
	});
	page.on("pageerror", (e) => problems.add(`pageerror: ${e.message}`));

	// ncRNA pilot has no finished training job yet.
	await page.goto("/?fixture=reset#compare");
	await expect(page.getByText("Nothing to compare yet")).toBeVisible();
	await shot(page, "40-compare-empty");

	// The newest comparison: three heads by record, 95% intervals, two unadjusted p-values.
	await page.evaluate(() => localStorage.setItem("isd-project", "4"));
	await page.goto("/?fixture#compare");
	await expect(
		page.getByRole("table", { name: "Held-out accuracy by job" }),
	).toBeVisible();
	await shot(page, "41-compare-labelled");

	const states: [number, string][] = [
		[39, "42-compare-conservative"],
		[34, "43-compare-approximate"],
		[35, "44-compare-few-units"],
		[36, "45-compare-dominant-unit"],
		[37, "46-compare-record-request"],
		[38, "47-compare-fallback"],
		[31, "48-compare-older-result"],
	];
	for (const [id, name] of states) {
		await openJob(page, id);
		await expect(page.getByRole("table").first()).toBeVisible();
		await shot(page, name);
	}

	await openJob(page, 33);
	await expect(
		page.getByText("Pairing held-out IDs and targets"),
	).toBeVisible();
	await shot(page, "49-compare-running");

	// The failed comparison selects its own heads again, so the setup says why they cannot be compared.
	await openJob(page, 32);
	await expect(page.getByRole("alert")).toBeVisible();
	await expect(page.getByText(/differs from reference job #21/)).toBeVisible();
	await shot(page, "50-compare-failed-not-comparable");

	// A new comparison of the heads of #40, by record against the MLP probe this time. (A hash-only goto would not
	// reload.)
	await page.reload();
	await page.getByRole("button", { name: "Compare", exact: true }).click();
	await expect(page.getByRole("checkbox", { name: /^#23 / })).toBeChecked();
	await page.getByLabel("Reference job", { exact: true }).selectOption("22");
	await page.getByLabel("Unit of analysis").selectOption("record");
	await page.getByLabel("Report name").fill("Rfam families · MLP as reference");
	await page.getByLabel("Seed", { exact: true }).scrollIntoViewIfNeeded();
	await page.waitForTimeout(250);
	await page.screenshot({
		path: `shots/${test.info().project.name}/51-compare-setup-unit.png`,
		animations: "disabled",
	});
	await page.getByRole("button", { name: "Compare heads" }).click();
	await expect(page.getByText(/· running/)).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "Rfam families · MLP as reference" }),
	).toBeVisible({ timeout: 15_000 });
	await page.getByRole("button", { name: "Export report files" }).click();
	await expect(page.getByText("Saved to")).toBeVisible();
	await shot(page, "52-compare-submitted-exported");
	await shot(page, "53-compare-viewport", false);

	writeFileSync(
		`shots/${test.info().project.name}/console-compare.txt`,
		problems.size
			? `${[...problems].join("\n")}\n`
			: "No console errors or warnings.\n",
	);
});
