import { writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

// Walks the development preview through every page and state in both themes and writes PNGs to shots/<viewport>-<theme>/.
// Run with `npm run shots`; the folder is git-ignored.

const tRNA =
	"GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA";
const tRNAStructure =
	"(((((((..((((........)))).(((((.......))))).....(((((.......))))))))))))....";
const importCsv = [
	"id,sequence,target,split",
	"lnc-0001,GGCUAGCUAGCUAGGCAUCGAUCGGAUCCGAUCGAUCGGCUAGCUAGCAUCGAUCGAUCGGAUC,tRNA,train",
	"lnc-0002,AUGCUAGCUAGCGGAUCGAUCGAUCGGCUAGCUAGCUAGCAUGCAUCGAUCGAUGCAUCGAUCGAUCGG,snoRNA,train",
	"lnc-0003,CCGGAUCGAUCGAUCGGCUAGCUAGCUAGCUAGCAUCGAUCGAUCGAUCGGAUCGAUCGAUC,miRNA precursor,test",
].join("\n");

async function shot(page: Page, name: string, fullPage = true) {
	// Let transitions and fonts settle.
	await page.evaluate(() => document.fonts.ready);
	await page.waitForTimeout(250);
	await page.screenshot({
		path: `shots/${test.info().project.name}/${name}.png`,
		fullPage,
		animations: "disabled",
	});
}

/** The application follows the system's theme only when the person chose that; the pictures' theme is the system's here. */
test.beforeEach(({ page }) =>
	page.addInitScript(() => localStorage.setItem("isd-theme", "system")),
);

async function nav(page: Page, name: string) {
	await page.getByRole("button", { name, exact: true }).click();
}

test("capture every page and state", async ({ page }) => {
	// Report console errors and warnings from the walk, so they can be fixed before review.
	const problems = new Set<string>();
	page.on("console", (m) => {
		if (m.type() === "error" || m.type() === "warning")
			problems.add(`${m.type()}: ${m.text().slice(0, 300)}`);
	});
	page.on("pageerror", (e) => problems.add(`pageerror: ${e.message}`));
	await page.goto("/?fixture=empty#projects");
	await expect(page.getByText("Start your first project")).toBeVisible();
	await shot(page, "01-projects-empty");

	await page.goto("/?fixture=reset#projects");
	await expect(
		page.getByRole("heading", { name: "rfam-pilot.csv · Record preview" }),
	).toBeVisible();
	await expect(page.getByRole("cell", { name: "trna-" }).first()).toBeVisible();
	await shot(page, "02-projects");

	await page.getByLabel("Dataset file").setInputFiles({
		name: "lncrna-batch-3.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(importCsv),
	});
	await page.getByRole("button", { name: "Column mapping" }).click();
	await shot(page, "03-projects-import");
	await page.goto("/?fixture#projects");

	await nav(page, "Predict");
	await expect(
		page.getByRole("button", { name: "Run prediction" }),
	).toBeEnabled();
	await shot(page, "04-predict");
	await page.getByRole("button", { name: "Run prediction" }).click();
	await expect(
		page.getByRole("heading", { name: "Prediction results" }),
	).toBeVisible({ timeout: 15_000 });
	await page
		.getByRole("table", { name: "Prediction results" })
		.getByRole("row")
		.nth(3)
		.click();
	await shot(page, "05-predict-result");

	await nav(page, "Train");
	await page.getByRole("button", { name: "Preview split" }).click();
	await expect(page.getByText(/train: \d+/)).toBeVisible();
	await shot(page, "06-train");
	await page.getByRole("button", { name: "Train head", exact: true }).click();
	await expect(
		page.getByRole("heading", { name: /Held-out test metrics/ }),
	).toBeVisible({ timeout: 15_000 });
	await shot(page, "07-train-result");

	await nav(page, "Atlas");
	await page.getByLabel("Search features").fill("hairpin");
	await page.getByLabel("Atlas RNA sequence").fill(tRNA);
	await page.getByLabel("Known structure").fill(tRNAStructure);
	await shot(page, "08-atlas");
	await page.getByRole("button", { name: "Inspect feature" }).click();
	await expect(
		page.getByRole("heading", { name: "Concept evidence" }),
	).toBeVisible({ timeout: 15_000 });
	await shot(page, "09-atlas-result");

	await nav(page, "Jobs");
	await expect(page.getByRole("table", { name: "Runs" })).toBeVisible();
	await shot(page, "10-jobs");

	await nav(page, "Single sequence");
	await expect(page.getByRole("button", { name: "Run locally" })).toBeVisible();
	await shot(page, "11-single");
	await page.getByRole("button", { name: "Load example" }).click();
	await page.getByRole("button", { name: "Run locally" }).click();
	await expect(
		page.getByRole("table", { name: "Ranked probabilities" }),
	).toBeVisible();
	await shot(page, "12-single-result");

	await page.keyboard.press("ControlOrMeta+k");
	await page.keyboard.type("trna");
	await expect(page.getByText(/Open trna-/).first()).toBeVisible();
	await shot(page, "13-command", false);
	await page.keyboard.press("Escape");

	await nav(page, "Projects");
	await page.getByRole("button", { name: /Switch project/ }).click();
	await expect(page.getByPlaceholder("Find a project…")).toBeVisible();
	await shot(page, "14-project-switcher", false);
	await page.keyboard.press("Escape");

	await page.getByRole("button", { name: "Collapse sidebar" }).click();
	await shot(page, "15-sidebar-rail", false);
	await page.getByRole("button", { name: "Expand sidebar" }).click();

	// The licences and third-party notices: the palette entry, then the preview's answer (the desktop app opens the
	// file in the system's viewer instead). The sidebar footer link shows in every full-page capture.
	await page.keyboard.press("ControlOrMeta+k");
	await page.keyboard.type("licences");
	await expect(
		page.getByRole("option", { name: "Licences and third-party notices" }),
	).toBeVisible();
	await shot(page, "17-notices-command", false);
	await page.keyboard.press("Enter");
	await expect(page.getByText(/open in the desktop app/)).toBeVisible();
	await shot(page, "18-notices-preview", false);

	await page.goto("/?kit");
	await expect(
		page.getByRole("heading", { name: "Component kit" }),
	).toBeVisible();
	await shot(page, "16-kit");
	writeFileSync(
		`shots/${test.info().project.name}/console.txt`,
		problems.size
			? `${[...problems].join("\n")}\n`
			: "No console errors or warnings.\n",
	);
});

// The version 2.0 components (docs/design/design-system.md, section 6) in both themes, side by side, and the overlays they
// open, in each theme: a menu, a tab's menu, a peek and a confirm dialog. The overlays are the part a still page hides.
test("capture the version 2.0 components", async ({ page }) => {
	await page.goto("/?components");
	await expect(page.getByRole("heading", { name: "Components" })).toBeVisible();
	await expect(page.getByRole("region", { name: "Light theme" })).toBeVisible();
	await shot(page, "60-components");
	for (const [theme, name] of [
		["dark", "Dark theme"],
		["light", "Light theme"],
	] as const) {
		const panel = page.getByRole("region", { name });
		await panel.getByRole("button", { name: "Dataset actions" }).click();
		await expect(
			page.getByRole("menu", { name: "Dataset actions" }),
		).toBeVisible();
		await shot(page, `61-components-menu-${theme}`, false);
		await page.keyboard.press("Escape");

		await panel
			.getByRole("tab", { name: /Figure-2/ })
			.first()
			.click({ button: "right" });
		await expect(page.getByRole("menu", { name: /tab menu/ })).toBeVisible();
		await shot(page, `62-components-tab-menu-${theme}`, false);
		await page.keyboard.press("Escape");

		await panel.getByRole("button", { name: "RNA-007:35–52" }).hover();
		await expect(page.getByRole("tooltip")).toBeVisible();
		await shot(page, `63-components-peek-${theme}`, false);
		await page.mouse.move(0, 0);

		await panel.getByRole("button", { name: "Stop a job…" }).click();
		await expect(page.getByRole("alertdialog")).toBeVisible();
		await shot(page, `64-components-dialog-${theme}`, false);
		await page.keyboard.press("Escape");
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
	}
});
