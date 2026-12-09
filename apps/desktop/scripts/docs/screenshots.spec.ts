import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page, test } from "@playwright/test";

// Writes the screenshots of the user guide's "Desktop app" pages to docs/user/desktop/img/, with stable names, from
// the development preview's demonstration workspace (/?fixture). Its data, devices, errors and Atlas evidence are
// invented; the guide says so. Run from apps/desktop, with no `npm run dev` running in this folder (Vite refuses a
// second dev server here), with
//
//     npx playwright test --config scripts/docs/playwright.config.ts
//
// and commit the changed images. Each image is a viewport or the box around one part of a page; the walk fails if a
// page no longer reaches the state an image shows. The walk also writes the accessibility tree of each captured part
// to shots/docs/aria/, to check the control names the guide quotes, and Playwright's output to shots/docs/.results/;
// both are git-ignored.
//
// Two runs on one computer give identical files, but fonts are rendered differently on each operating system, so a
// run elsewhere can change images by a few pixels. The committed images were made on macOS 15 on Apple Silicon.

const images = fileURLToPath(
	new URL("../../../../docs/user/desktop/img/", import.meta.url),
);
const aria = fileURLToPath(new URL("../../shots/docs/aria/", import.meta.url));

// Synthetic inputs, so that no image pairs a real RNA with the preview's invented numbers: a random sequence for
// Single sequence, and a two-hairpin construct with its dot-bracket structure for Atlas.
const singleSequence =
	"ACCGCAUGGGGGAGUUGUACCCAGGUCUUAUCCCCAGCAAUCUGGCGCCCUUCAUUGGAUUGCCCUGCAGAGUAGCACGACUUUGC";
const hairpins = "GGACUCGAUCCGAAAGAACGGAUCGAGUCCAUAUGCAUGCUUCGGCAUGC";
const hairpinStructure = "((((((((((((......))))))))))))....((((((....))))))";
const importCsv = [
	"id,sequence,target,split",
	"lnc-0001,GGCUAGCUAGCUAGGCAUCGAUCGGAUCCGAUCGAUCGGCUAGCUAGCAUCGAUCGAUCGGAUC,tRNA,train",
	"lnc-0002,AUGCUAGCUAGCGGAUCGAUCGAUCGGCUAGCUAGCUAGCAUGCAUCGAUCGAUGCAUCGAUCGAUCGG,snoRNA,train",
	"lnc-0003,CCGGAUCGAUCGAUCGGCUAGCUAGCUAGCUAGCAUCGAUCGAUCGAUCGGAUCGAUCGAUC,miRNA precursor,test",
].join("\n");

/** Space kept around a cropped part, in CSS pixels; none around a dialog, which floats over the page. */
const margin = 12;

async function settle(page: Page) {
	await page.evaluate(() => document.fonts.ready);
	// Let transitions finish and the mouse leave hover states.
	await page.mouse.move(0, 0);
	await page.waitForTimeout(300);
}

/** Saves the viewport, or the smallest box around `parts` plus a margin. */
async function capture(page: Page, name: string, ...parts: Locator[]) {
	await settle(page);
	if (!parts.length) {
		await page.screenshot({
			path: `${images}${name}.png`,
			animations: "disabled",
		});
		writeFileSync(
			`${aria}${name}.txt`,
			await page.locator("body").ariaSnapshot(),
		);
		return;
	}
	await page.evaluate(() => window.scrollTo(0, 0));
	const dialog =
		parts.length === 1 && (await parts[0].getAttribute("role")) === "dialog";
	const space = dialog ? 0 : margin;
	const boxes = [];
	for (const part of parts) {
		const box = await part.boundingBox({ timeout: 10_000 });
		if (!box) throw new Error(`${name}: a part is not visible`);
		boxes.push(box);
	}
	const left = Math.max(0, Math.min(...boxes.map((b) => b.x)) - space);
	const top = Math.max(0, Math.min(...boxes.map((b) => b.y)) - space);
	const right = Math.max(...boxes.map((b) => b.x + b.width)) + space;
	const bottom = Math.max(...boxes.map((b) => b.y + b.height)) + space;
	await page.screenshot({
		path: `${images}${name}.png`,
		fullPage: true,
		animations: "disabled",
		clip: { x: left, y: top, width: right - left, height: bottom - top },
	});
	const trees = await Promise.all(parts.map((p) => p.ariaSnapshot()));
	writeFileSync(`${aria}${name}.txt`, trees.join("\n\n"));
}

async function nav(page: Page, name: string) {
	await page
		.getByRole("navigation", { name: "Workspace navigation" })
		.getByRole("button", { name, exact: true })
		.click();
}

/** The page's configuration column (the Workbench aside). */
const setup = (page: Page) => page.getByRole("main").getByRole("complementary");

/** The Workbench's result column, beside the configuration. */
const column = (page: Page) =>
	page.locator('[data-slot="workbench"] > div > div').last();

/**
 * The card titled `heading`: the section whose own header holds it, else the innermost section that holds it, else
 * the block of the result column that does.
 */
async function card(page: Page, heading: string | RegExp) {
	const titled = page.getByRole("heading", { name: heading });
	const sections = page
		.getByRole("main")
		.locator('section[data-slot$="section"]')
		.filter({ has: titled });
	const own = sections.filter({
		has: page.locator(":scope > header").filter({ has: titled }),
	});
	if (await own.count()) return own.first();
	if (await sections.count()) return sections.last();
	return column(page).locator("> *").filter({ has: titled }).first();
}

test("capture the desktop screenshots of the user guide", async ({ page }) => {
	mkdirSync(images, { recursive: true });
	mkdirSync(aria, { recursive: true });

	// The window: the demonstration workspace on its Projects page.
	await page.goto("/?fixture=reset#projects");
	await expect(
		page.getByRole("heading", { name: "rfam-pilot.csv · Record preview" }),
	).toBeVisible();
	await capture(page, "window");
	// The other images are parts of pages. A taller window shows each configuration column whole, at the same scale.
	await page.setViewportSize({ width: 1440, height: 1800 });

	// Projects and data.
	await page.getByRole("button", { name: "New project" }).first().click();
	await expect(page.getByRole("dialog")).toBeVisible();
	await capture(page, "new-project", page.getByRole("dialog"));
	await page.keyboard.press("Escape");
	// The rest of the window is hidden from assistive technology until the dialog has gone.
	await expect(page.getByRole("dialog")).toBeHidden();

	await capture(
		page,
		"projects",
		page.locator('[data-slot="page-header"]'),
		await card(page, "Datasets"),
	);
	await page.getByLabel("Dataset file").setInputFiles({
		name: "lncrna-batch-3.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(importCsv),
	});
	await page.getByRole("button", { name: "Column mapping" }).click();
	await capture(page, "import-dataset", await card(page, "Import dataset"));

	// Predict over the dataset in use.
	await nav(page, "Predict");
	await expect(
		page.getByRole("button", { name: "Run prediction" }),
	).toBeEnabled();
	await capture(page, "predict-setup", setup(page));
	await page
		.getByRole("button", { name: "Model resources and head catalog" })
		.click();
	await capture(
		page,
		"predict-resources",
		await card(page, /Model resources and head catalog/),
	);
	await page
		.getByRole("button", { name: "Model resources and head catalog" })
		.click();
	await page.getByRole("button", { name: "Run prediction" }).click();
	const results = page.getByRole("table", { name: "Prediction results" });
	await expect(results).toBeVisible({ timeout: 15_000 });
	await results.getByRole("row").nth(3).click();
	await capture(
		page,
		"predict-results",
		await card(page, "Prediction results"),
	);
	await page.getByRole("button", { name: "Provenance" }).click();
	await capture(
		page,
		"predict-provenance",
		await card(page, "Prediction results"),
	);

	// One sequence.
	await nav(page, "Single sequence");
	await page.getByPlaceholder("Paste one RNA sequence").fill(singleSequence);
	await page.getByRole("button", { name: "Run locally" }).click();
	await expect(
		page.getByRole("table", { name: "Ranked probabilities" }),
	).toBeVisible();
	await capture(
		page,
		"single-sequence",
		page.locator('[data-slot="page-header"]'),
		setup(page),
		page.getByRole("region", { name: "Result" }),
	);

	// Train a regression head, in the demonstration project with numeric targets.
	await page.evaluate(() => localStorage.setItem("isd-project", "3"));
	await page.goto("/?fixture#train");
	await page.getByRole("button", { name: "Preview split" }).click();
	await expect(page.getByText(/train: \d+/)).toBeVisible();
	await capture(page, "train-setup", setup(page));
	await page.getByRole("button", { name: "Train head", exact: true }).click();
	await expect(
		page.getByRole("heading", { name: /Held-out test metrics/ }),
	).toBeVisible({ timeout: 15_000 });
	await capture(
		page,
		"train-metrics",
		await card(page, /Held-out test metrics/),
	);
	await capture(page, "train-loss", await card(page, "Loss by epoch"));

	// Compare two regression heads trained on the same split.
	await page.evaluate(() => localStorage.setItem("isd-project", "4"));
	await page.goto("/?fixture#compare");
	// The hash alone does not reload the page, and the project is read at start-up.
	await page.reload();
	await expect(
		page.getByRole("table", { name: "Held-out accuracy by job" }),
	).toBeVisible();
	const checked = page.getByRole("checkbox", { checked: true });
	while (await checked.count()) await checked.first().uncheck();
	await page.getByRole("checkbox", { name: /^#24 / }).check();
	await page.getByRole("checkbox", { name: /^#25 / }).check();
	await page.getByLabel("Report name").fill("Linear and MLP heads");
	await capture(page, "compare-setup", setup(page));
	await page.getByRole("button", { name: "Compare heads" }).click();
	await expect(
		page.getByRole("heading", { name: "Linear and MLP heads" }),
	).toBeVisible({ timeout: 15_000 });
	await capture(
		page,
		"compare-summary",
		await card(page, "Linear and MLP heads"),
		column(page).locator("> [role=status]").last(),
	);
	await capture(page, "compare-rmse", await card(page, "Held-out RMSE"));
	await page.getByRole("button", { name: "Export report files" }).click();
	await expect(page.getByText("Saved to")).toBeVisible();
	await capture(page, "compare-report", await card(page, "Report files"));

	// Atlas, then Jobs, in the first demonstration project.
	await page.evaluate(() => localStorage.setItem("isd-project", "1"));
	await page.goto("/?fixture=reset#atlas");
	await page.getByLabel("Search features").fill("hairpin");
	await page.getByLabel("Atlas RNA sequence").fill(hairpins);
	await page.getByLabel("Known structure").fill(hairpinStructure);
	await page.getByRole("button", { name: "Inspect feature" }).click();
	await expect(
		page.getByRole("heading", { name: "Concept evidence" }),
	).toBeVisible({ timeout: 15_000 });
	await capture(page, "atlas-setup", setup(page));
	await capture(page, "atlas-tracks", await card(page, /^Feature #/));
	await capture(page, "atlas-evidence", await card(page, "Concept evidence"));

	// Jobs, the command palette and the notices.
	await nav(page, "Jobs");
	await expect(page.getByRole("table", { name: "Runs" })).toBeVisible();
	await capture(
		page,
		"jobs",
		page.locator('[data-slot="page-header"]'),
		page.getByRole("table", { name: "Runs" }),
	);
	await page.keyboard.press("ControlOrMeta+k");
	await page.keyboard.type("licences");
	await expect(
		page.getByRole("option", { name: "Licences and third-party notices" }),
	).toBeVisible();
	await capture(page, "notices", page.getByRole("dialog"));
});
