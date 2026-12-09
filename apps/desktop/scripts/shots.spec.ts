import { writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

// Walks the development preview through every page and state and writes PNGs to shots/<viewport>/. Run with
// `npm run shots`; the folder is git-ignored.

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
