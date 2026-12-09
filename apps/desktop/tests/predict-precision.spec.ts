import { expect, type Locator, type Page, test } from "@playwright/test";
import { type FixtureOptions, installFixture } from "../src/fixture/runtime";
import type { Prediction } from "../src/prediction";

// Backbone precision on the Predict pages. The fixture resolves precision as the runtime does: a 160M-Beta head card
// declares bfloat16, which runs by default on a GPU (cuda:0), at float32 on CPU (with a warning) and at float32 on
// cuda:1, a GPU without bfloat16 (fallback, with a warning); a request names float32 or bfloat16, and a combination
// the device cannot run is refused. sessionStorage "test-older-runtime" drops every precision field, as from a
// runtime before they were reported.

const head = "160M-Beta/function/ncrna_class/seed-44";
const cpuWarning = `The head card of ${head} declares bfloat16 input states, but this prediction ran the backbone at float32 (Studio's default on CPU, where bfloat16 is several times slower), so its outputs can differ from those at the card's precision by up to about 0.02; request precision "bfloat16" to use the card's precision.`;
const requestedWarning = `The head card of ${head} declares bfloat16 input states, but this prediction ran the backbone at float32 (as requested), so its outputs can differ from those at the card's precision by up to about 0.02; request precision "bfloat16" to use the card's precision.`;
const fallbackWarning = `The head card of ${head} declares bfloat16 input states, but the cuda:1 device cannot run the backbone at bfloat16 (this GPU has no bfloat16 support), so this prediction ran it at float32 and its outputs can differ from those at the card's precision by up to about 0.02.`;
const refusal =
	"The cuda:1 device cannot run the backbone at bfloat16 (this GPU has no bfloat16 support). Request float32 or choose another device.";

async function openPredict(page: Page) {
	const options: FixtureOptions = { rich: true };
	await page.addInitScript(installFixture, options);
	await page.goto("/#projects");
	await page.getByLabel("New project name").fill("Precision project");
	await page
		.getByRole("button", { name: "Create project", exact: true })
		.click();
	await page.getByLabel("Dataset file").setInputFiles({
		name: "precision.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(
			"id,sequence\nfirst,GCGGAUUUAGCU\nsecond,ACGUACGUACGU\nthird,UUAGGCCAUGCA",
		),
	});
	await page
		.getByRole("button", { name: "Import dataset", exact: true })
		.click();
	await expect(
		page.getByRole("heading", { name: "precision.csv · Record preview" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Predict", exact: true }).click();
}

const precisionSelect = (page: Page) =>
	page.getByLabel("Precision", { exact: true });
/** The value under a provenance label. */
const value = (scope: Locator, label: string) =>
	scope.locator(`dt:text-is("${label}") + dd`);
const warnings = (page: Page) =>
	page
		.locator('[data-slot="callout"]')
		.filter({ has: page.locator('p:text-is("Warning")') });
/** The parameters of the latest job, as the page submitted them. */
const submitted = (page: Page) =>
	page.evaluate(
		() =>
			JSON.parse(localStorage.getItem("test-store") ?? "{}").jobs[0]
				.parameters as Record<string, unknown>,
	);

/** Runs the setup as it stands, waits for job #id to finish and opens its provenance. */
async function run(page: Page, id: number) {
	await page.getByRole("button", { name: "Run prediction" }).click();
	// The previous results give way to the running state (rich fixture jobs take several polls).
	const provenanceButton = page.getByRole("button", { name: "Provenance" });
	await expect(provenanceButton).toHaveCount(0);
	await expect(page.getByText(/^3 records · RNA classification ·/)).toBeVisible(
		{ timeout: 15_000 },
	);
	await provenanceButton.click();
	const provenance = page
		.locator("dl")
		.filter({ has: page.locator('dt:text-is("Job")') });
	await expect(value(provenance, "Job")).toHaveText(`#${id}`);
	return provenance;
}

async function expectPrecision(
	provenance: Locator,
	used: string,
	source: string,
	declared: string,
) {
	for (const label of [
		"Backbone precision",
		"Precision source",
		"Head card precision",
	])
		await expect(provenance.locator(`dt:text-is("${label}")`)).toHaveCount(1);
	await expect(value(provenance, "Backbone precision")).toHaveText(used);
	await expect(value(provenance, "Precision source")).toHaveText(source);
	await expect(value(provenance, "Head card precision")).toHaveText(declared);
}

test("the Precision choice appears only for a released head whose card declares bfloat16", async ({
	page,
}) => {
	await openPredict(page);
	const model = page.getByLabel("Foundation model");
	// 10M-Alpha's head card declares no precision.
	await expect(page.getByLabel("Workflow / head")).toHaveValue(
		"rna_classification",
	);
	await expect(precisionSelect(page)).toHaveCount(0);

	await model.selectOption("160M-Beta");
	await expect(precisionSelect(page)).toBeVisible();
	await expect(precisionSelect(page).locator("option")).toHaveText([
		"Default for this device",
		"float32",
		"bfloat16",
	]);
	await expect(precisionSelect(page)).toHaveValue("");
	await expect(
		page.getByText(
			"The head card declares bfloat16. Default: bfloat16 on a GPU, float32 on a CPU.",
		),
	).toBeVisible();
	// The secondary-structure and PUM2 heads declare bfloat16 too; the interface head declares float32.
	const workflow = page.getByLabel("Workflow / head");
	await workflow.selectOption("secondary_structure");
	await expect(precisionSelect(page)).toBeVisible();
	await workflow.selectOption("rna_protein_binding");
	await expect(precisionSelect(page)).toBeVisible();
	await workflow.selectOption("molecular_interface");
	await expect(workflow).toHaveValue("molecular_interface");
	await expect(precisionSelect(page)).toHaveCount(0);

	// A runtime that does not list the card's precision: no choice.
	await page.evaluate(() => sessionStorage.setItem("test-older-runtime", "1"));
	await model.selectOption("10M-Alpha");
	await model.selectOption("160M-Beta");
	await expect(page.getByLabel("Workflow / head")).toHaveValue(
		"rna_classification",
	);
	await expect(precisionSelect(page)).toHaveCount(0);
});

test("the head catalog lists each card's precision when the runtime does", async ({
	page,
}) => {
	await openPredict(page);
	const model = page.getByLabel("Foundation model", { exact: true });
	const heads = page.getByRole("table", { name: "Released heads" });
	async function search() {
		await page.getByRole("button", { name: "Search head catalog" }).click();
		await expect(heads.getByRole("row").nth(1)).toBeVisible();
	}
	await page
		.getByRole("button", { name: /Model resources and head catalog/ })
		.click();

	await model.selectOption("160M-Beta");
	await search();
	await expect(heads.getByRole("columnheader")).toHaveText([
		"Task",
		"Seed",
		"Cache",
		"Card precision",
	]);
	const precisionOf = (task: string) =>
		heads.getByRole("row").filter({ hasText: task }).getByRole("cell").last();
	await expect(precisionOf("function/ncrna_class")).toHaveText("bfloat16");
	await expect(precisionOf("structure/bprna_pairs")).toHaveText("bfloat16");
	await expect(precisionOf("PUM2_K562")).toHaveText("bfloat16");
	await expect(precisionOf("interaction/binding_interface")).toHaveText(
		"float32",
	);

	// 10M-Alpha's cards declare none.
	await model.selectOption("10M-Alpha");
	await search();
	await expect(precisionOf("function/ncrna_class")).toHaveText("none");

	// An older runtime lists no precision: no column.
	await page.evaluate(() => sessionStorage.setItem("test-older-runtime", "1"));
	await search();
	await expect(heads.getByRole("columnheader")).toHaveText([
		"Task",
		"Seed",
		"Cache",
	]);
});

test("the request names a precision only when one is chosen", async ({
	page,
}) => {
	await openPredict(page);
	await page.getByLabel("Foundation model").selectOption("160M-Beta");
	await run(page, 1);
	expect(await submitted(page)).not.toHaveProperty("precision");

	await precisionSelect(page).selectOption("float32");
	await expect(page.getByText(/records on .* at float32$/)).toBeVisible();
	await run(page, 2);
	expect(await submitted(page)).toMatchObject({
		model: "160M-Beta",
		precision: "float32",
	});

	// A choice is dropped with the head that offered it.
	await precisionSelect(page).selectOption("bfloat16");
	await page.getByLabel("Foundation model").selectOption("10M-Alpha");
	await expect(precisionSelect(page)).toHaveCount(0);
	await run(page, 3);
	const parameters = await submitted(page);
	expect(parameters.model).toBe("10M-Alpha");
	expect(parameters).not.toHaveProperty("precision");
	await page.getByLabel("Foundation model").selectOption("160M-Beta");
	await expect(precisionSelect(page)).toHaveValue("");
});

test("provenance and warnings for the default, requested and fallback precision", async ({
	page,
}) => {
	await openPredict(page);
	const device = page.getByLabel("Device", { exact: true });
	// 10M-Alpha: float32, the card declares none, nothing to warn about.
	let provenance = await run(page, 1);
	await expectPrecision(
		provenance,
		"float32",
		"Default for this device",
		"None declared",
	);
	await expect(warnings(page)).toHaveCount(0);

	// 160M-Beta on a GPU: the card's bfloat16 by default.
	await page.getByLabel("Foundation model").selectOption("160M-Beta");
	await device.selectOption("cuda:0");
	provenance = await run(page, 2);
	await expectPrecision(
		provenance,
		"bfloat16",
		"Default for this device",
		"bfloat16",
	);
	await expect(warnings(page)).toHaveCount(0);

	// On CPU: float32 by default, and the runtime's warning verbatim above the results.
	await device.selectOption("cpu");
	provenance = await run(page, 3);
	await expectPrecision(
		provenance,
		"float32",
		"Default for this device",
		"bfloat16",
	);
	await expect(warnings(page)).toHaveCount(1);
	await expect(page.getByText(cpuWarning, { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Export results" }).click();
	await expect(page.getByText(/Saved to/)).toBeVisible();
	const exported = await page.evaluate(() =>
		JSON.parse(localStorage.getItem("test-export") ?? "null"),
	);
	expect(exported).toMatchObject({
		precision: "float32",
		precision_source: "default",
		declared_precision: "bfloat16",
		warnings: [cpuWarning],
	});

	// Requested bfloat16 on CPU: the card's precision, no warning.
	await precisionSelect(page).selectOption("bfloat16");
	provenance = await run(page, 4);
	await expectPrecision(provenance, "bfloat16", "Requested", "bfloat16");
	await expect(warnings(page)).toHaveCount(0);

	// Requested float32 on a GPU: as asked, with the warning.
	await device.selectOption("cuda:0");
	await precisionSelect(page).selectOption("float32");
	provenance = await run(page, 5);
	await expectPrecision(provenance, "float32", "Requested", "bfloat16");
	await expect(page.getByText(requestedWarning, { exact: true })).toBeVisible();

	// The default on a GPU without bfloat16: float32 instead, with the warning.
	await device.selectOption("cuda:1");
	await precisionSelect(page).selectOption("");
	provenance = await run(page, 6);
	await expectPrecision(
		provenance,
		"float32",
		"Fallback: the device cannot run the default",
		"bfloat16",
	);
	await expect(warnings(page)).toHaveCount(1);
	await expect(page.getByText(fallbackWarning, { exact: true })).toBeVisible();
});

test("a result without the precision fields shows them as unknown and no warning", async ({
	page,
}) => {
	await openPredict(page);
	await page.evaluate(() => sessionStorage.setItem("test-older-runtime", "1"));
	await page.getByLabel("Foundation model").selectOption("160M-Beta");
	await page.getByLabel("Device", { exact: true }).selectOption("cpu");
	const provenance = await run(page, 1);
	await expectPrecision(provenance, "Unknown", "Unknown", "Unknown");
	await expect(warnings(page)).toHaveCount(0);
});

test("a precision the device cannot run is refused with the runtime's message", async ({
	page,
}) => {
	await openPredict(page);
	await page.getByLabel("Foundation model").selectOption("160M-Beta");
	await page.getByLabel("Device", { exact: true }).selectOption("cuda:1");
	await precisionSelect(page).selectOption("bfloat16");
	await page.getByRole("button", { name: "Run prediction" }).click();
	await expect(page.getByText(refusal, { exact: true })).toBeVisible({
		timeout: 15_000,
	});
	await expect(page.getByText("No results from this run")).toBeVisible();
	await expect(warnings(page)).toHaveCount(0);
});

const single: Prediction = {
	sequence: "ACGU",
	model: "test-model",
	model_revision: "model-test-revision",
	head: "test-head",
	head_revision: "head-test-revision",
	runtime_revision: "runtime-test-revision",
	depth: 12,
	seed: 44,
	device: "cpu",
	data_source: "user input",
	scores: [
		{ label: "Class A", probability: 0.875 },
		{ label: "Class B", probability: 0.125 },
	],
};

for (const precision of ["float32", undefined])
	test(`Single sequence shows the backbone precision only when the result reports it (${precision ?? "absent"})`, async ({
		page,
	}) => {
		const options: FixtureOptions = {
			strict: true,
			prediction: precision ? { ...single, precision } : single,
		};
		await page.addInitScript(installFixture, options);
		await page.goto("/");
		await page.getByRole("textbox", { name: "RNA sequence" }).fill("ACGU");
		await page.getByRole("button", { name: "Run locally" }).click();
		await page.getByRole("button", { name: "Provenance" }).click();
		const provenance = page
			.locator("dl")
			.filter({ has: page.locator('dt:text-is("Device")') });
		await expect(value(provenance, "Device")).toHaveText("cpu");
		if (precision)
			await expect(value(provenance, "Backbone precision")).toHaveText(
				precision,
			);
		else
			await expect(
				provenance.locator('dt:text-is("Backbone precision")'),
			).toHaveCount(0);
		await expect(
			provenance.locator(
				'dt:text-is("Precision source"), dt:text-is("Head card precision")',
			),
		).toHaveCount(0);
		await expect(warnings(page)).toHaveCount(0);
	});
