import { expect, type Page, test } from "@playwright/test";
import { installFixture } from "../src/fixture/runtime";

async function desktop(page: Page) {
	await page.addInitScript(installFixture, {});
	await page.goto("/#projects");
}
async function createDataset(page: Page, csv: string) {
	await page.getByLabel("New project name").fill("QA project");
	await page
		.getByRole("button", { name: "Create project", exact: true })
		.click();
	await page.getByLabel("Dataset file").setInputFiles({
		name: "qa.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(csv),
	});
	await page
		.getByRole("button", { name: "Import dataset", exact: true })
		.click();
	await expect(
		page.getByRole("heading", { name: "qa.csv · Record preview" }),
	).toBeVisible();
}
test("imports chosen RNA, checks workflow limits, runs compatible head and exports matching IDs", async ({
	page,
}) => {
	await desktop(page);
	await createDataset(page, "id,sequence\nfirst,ACGU\nsecond,CUGA");
	await page.getByRole("button", { name: "Predict", exact: true }).click();
	await page.getByLabel("Workflow / head").selectOption("rna_protein_binding");
	await expect(
		page.getByRole("button", { name: "Run prediction" }),
	).toBeDisabled();
	await page.getByLabel("Workflow / head").selectOption("rna_classification");
	await expect(
		page.getByText(/Head: 10M-Alpha\/function\/ncrna_class\/seed-44/),
	).toBeVisible();
	await page.getByRole("button", { name: "Run prediction" }).click();
	await page.getByRole("button", { name: "second", exact: true }).click();
	await expect(
		page.getByRole("heading", { name: "Record · second" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Export results" }).click();
	await expect(
		page.getByText("Saved to Downloads/isd-studio-results.json"),
	).toBeVisible();
	const full = await page.evaluate(() =>
		JSON.parse(localStorage.getItem("test-export") ?? "null"),
	);
	expect(full.records.map((v: { id: string }) => v.id)).toEqual([
		"first",
		"second",
	]);
	expect(full.model_revision).toBe("fixture-model");
	await page.getByLabel("Selected record only").check();
	await page.getByLabel("Export format").selectOption("csv");
	await page.getByRole("button", { name: "Export results" }).click();
	const subset = await page.evaluate(() => localStorage.getItem("test-export"));
	expect(subset).toContain("second");
	expect(subset).not.toContain("first");
});
test("imports labels, previews a held-out split, trains and reuses a persisted head", async ({
	page,
}) => {
	await desktop(page);
	await createDataset(
		page,
		"id,sequence,target,split\nr1,ACGU,a,train\nr2,GCUA,b,train\nr3,ACUG,a,train\nr4,CGUA,b,train\nr5,GCUU,a,validation\nr6,AUCG,b,validation\nr7,GUUU,a,test\nr8,CCCC,b,test",
	);
	await page.getByRole("button", { name: "Train", exact: true }).click();
	await page.getByRole("button", { name: "Preview split" }).click();
	await expect(
		page.getByText("train: 4 · validation: 2 · test: 2"),
	).toBeVisible();
	await page.getByRole("button", { name: "Train head", exact: true }).click();
	await expect(
		page.getByRole("heading", { name: "Held-out test metrics (n = 2)" }),
	).toBeVisible();
	await expect(page.getByText("macro f1", { exact: true })).toBeVisible();
	await page.reload();
	await page
		.getByRole("button", { name: "Reload predictor with this head" })
		.click();
	await expect(page.getByLabel("Workflow / head")).toHaveValue("probe:17");
	await page.getByRole("button", { name: "Run prediction" }).click();
	await expect(page.getByText("Prediction: a")).toBeVisible();
	const payload = await page.evaluate(
		() => JSON.parse(localStorage.getItem("test-store") ?? "{}").jobs[0],
	);
	expect(payload.operation).toBe("models.apply_probe");
	expect(payload.parameters.artifact_id).toBe(17);
});
test("links feature evidence to the correct 1-based activation, attention, pair and stage", async ({
	page,
}) => {
	await desktop(page);
	await page.getByRole("button", { name: "Atlas", exact: true }).click();
	await page.getByLabel("Search features").fill("hairpin");
	await expect(
		page.getByRole("combobox", { name: "Feature", exact: true }),
	).toHaveValue("23");
	await page.getByLabel("Atlas RNA sequence").fill("ACGU");
	await page.getByLabel("Known structure").fill("(..)");
	await page.getByRole("button", { name: "Inspect feature" }).click();
	await expect(page.getByText(/backbone bfloat16/)).toContainText(
		"per-query row normalization",
	);
	await expect(page.getByText("reference-42", { exact: true })).toBeVisible();
	await expect(page.getByTitle("0.8125")).toBeVisible();
	const grid = page.getByRole("button", {
		name: "Attention matrix cell selection",
	});
	const bounds = await grid.boundingBox();
	if (!bounds) throw Error("Missing rendered attention map");
	await grid.click({
		position: { x: bounds.width * 0.375, y: bounds.height * 0.625 },
	});
	await expect(page.getByLabel("Nucleotide cursor")).toHaveValue("3");
	await expect(page.getByLabel("Attention target")).toHaveValue("2");
	const colors = await grid.locator("canvas").evaluate((c) => {
		const ctx = (c as HTMLCanvasElement).getContext("2d");
		return [
			[1, 2],
			[2, 1],
		].map(([x, y]) => Array.from(ctx?.getImageData(x, y, 1, 1).data ?? []));
	});
	expect(colors[0]).not.toEqual(colors[1]);
	await expect(page.getByText("Attention 3 → 2").locator("..")).toContainText(
		"0.45",
	);
	await expect(
		page.getByText("Activation", { exact: true }).locator(".."),
	).toContainText("1.75");
	await expect(
		page.getByText("Stage 3 · hidden RMS").locator(".."),
	).toContainText("3.25");
	await page.getByLabel("Nucleotide cursor").fill("1");
	await expect(page.getByText(/Position 1: 4/)).toBeVisible();
});

test("cancel a queued prediction and rerun the same dataset", async ({
	page,
}) => {
	await desktop(page);
	await createDataset(page, "id,sequence\nf1,ACGU\nf2,CCGU");
	await page.getByRole("button", { name: "Predict", exact: true }).click();
	await page.getByRole("button", { name: "Run prediction" }).click();
	await page.getByRole("button", { name: "Cancel job" }).click();
	await page.getByRole("button", { name: "Stop job" }).click();
	await expect(page.getByText(/Job #1 · cancelled/)).toBeVisible();
	const controls = page.locator("details.controls");
	if (
		!(await controls
			.getByRole("button", { name: "Run prediction" })
			.isVisible())
	)
		await controls.locator("summary").first().click();
	await page.getByRole("button", { name: "Run prediction" }).click();
	await expect(
		page.getByRole("button", { name: "f2", exact: true }),
	).toBeVisible();
});

test("partial SAE evidence remains resumable after the inference weights are ready", async ({
	page,
}) => {
	await desktop(page);
	await page.evaluate(() => sessionStorage.setItem("test-partial", "1"));
	await page.getByRole("button", { name: "Atlas", exact: true }).click();
	await expect(
		page.getByText(/Resume setup to fetch remaining reports/),
	).toBeVisible();
	await page.getByLabel("Atlas RNA sequence").fill("ACGU");
	await page.getByRole("button", { name: "Inspect feature" }).click();
	await expect(
		page.getByRole("heading", { name: "Concept evidence" }),
	).toBeVisible();
	await expect(page.getByText(/Evidence is not fully cached/)).toBeVisible();
	await expect(page.getByText(/No published association/)).toHaveCount(0);
});
