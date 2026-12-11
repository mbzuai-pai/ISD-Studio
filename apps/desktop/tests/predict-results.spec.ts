import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	type FixtureOptions,
	fixtureOptions,
	installFixture,
} from "../src/fixture/runtime";

// The fixture answers RNA classification only. These flows wrap its native bridge so that the other released
// workflows and the heads trained in a project return small, hand-set outputs, then check what the Predict page
// reads from each: the results table, the record inspector, provenance and j / k selection.

/** Wraps the fixture's __TAURI_INTERNALS__.invoke when it is installed. Self-contained: Playwright serialises it. */
function extendPredict() {
	// biome-ignore lint/suspicious/noExplicitAny: the bridge's payloads are untyped JSON, shaped by the fixture.
	type Any = Record<string, any>;
	const workflow = (id: string) => ({
		id,
		task: id,
		head_path: id === "mutation_effect" ? null : `10M-Alpha/${id}/seed-44`,
		ready: true,
		seed: id === "mutation_effect" ? null : 44,
		depth: 12,
		available_seeds: id === "mutation_effect" ? [] : [44],
		min_length: 1,
		max_length: 1022,
	});
	// Record k of length n: pairs 1–n (0.9) and 2–(n−1) (0.6); a protein interface peak of 0.82 at position k + 3;
	// log odds −1.5 for a variant at position 2, +0.75 otherwise.
	function output(id: string, sequence: string, k: number, r: Any) {
		const n = sequence.length;
		if (id === "secondary_structure") {
			const m = Array.from({ length: n }, () => Array(n).fill(0));
			m[0][n - 1] = m[n - 1][0] = 0.9;
			m[1][n - 2] = m[n - 2][1] = 0.6;
			return {
				pair_probabilities: m,
				threshold: 0.5,
				candidate_pairs: [
					[1, n],
					[2, n - 1],
				],
			};
		}
		if (id === "molecular_interface")
			return {
				labels: ["protein", "RNA"],
				probabilities: Array.from({ length: n }, (_, i) =>
					i === k + 2 ? [0.82, 0.1] : [0.05, 0.1],
				),
			};
		return {
			variants: (r.variants as Any[]).map((v) => ({
				...v,
				log_odds: v.position === 2 ? -1.5 : 0.75,
			})),
		};
	}
	function transform(job: Any) {
		if (job.status !== "succeeded" || !job.result) return job;
		const p = job.parameters;
		if (job.operation === "models.apply_probe" && p.artifact_id === 18)
			return {
				...job,
				result: {
					...job.result,
					task: "regression",
					predictions: p.records.map((r: Any, k: number) => ({
						id: r.id,
						prediction: -12.5 - k,
					})),
				},
			};
		if (job.operation !== "models.predict") return job;
		// The runtime resolved a different device than the job records: provenance must show one Device.
		if (p.workflow === "rna_classification")
			return { ...job, result: { ...job.result, device: "cuda:0" } };
		return {
			...job,
			result: {
				...job.result,
				workflow: p.workflow,
				head: `10M-Alpha/${p.workflow}/seed-44`,
				records: p.records.map((r: Any, k: number) => ({
					id: r.id,
					output: output(p.workflow, r.sequence, k, r),
				})),
			},
		};
	}
	async function handle(
		// biome-ignore lint/suspicious/noExplicitAny: the bridge's payloads are untyped JSON, shaped by the fixture.
		original: (command: string, args?: Any) => Promise<any>,
		command: string,
		args: Any = {},
	) {
		if (command !== "scientific_request") return original(command, args);
		if (args.action === "workflows")
			return {
				workflows: [
					"rna_classification",
					"secondary_structure",
					"molecular_interface",
					"mutation_effect",
				].map(workflow),
			};
		if (args.action === "probe") return { task: "probe", model: "10M-Alpha" };
		const value = await original(command, args);
		if (args.action === "project")
			return {
				...value,
				experiments: [
					...(value.experiments ?? []),
					{
						id: 9,
						name: "Probe training",
						dataset_id: 1,
						artifacts: [
							{ id: 17, name: "Linear probe", kind: "probe", path: "p17" },
							{ id: 18, name: "Stability", kind: "probe", path: "p18" },
						],
					},
				],
			};
		if (args.action === "job") return transform(value);
		if (args.action === "jobs") return value.map(transform);
		return value;
	}
	let internals: Any;
	Object.defineProperty(window, "__TAURI_INTERNALS__", {
		configurable: true,
		get: () => internals,
		set(value: Any) {
			const original = value.invoke.bind(value);
			internals = {
				...value,
				invoke: (command: string, args?: Any) =>
					handle(original, command, args),
			};
		},
	});
}

async function openPredict(page: Page) {
	await page.addInitScript(extendPredict);
	await page.addInitScript(installFixture, {});
	await page.goto("/#projects");
	await page.getByLabel("New project name").fill("Results project");
	await page
		.getByRole("button", { name: "Create project", exact: true })
		.click();
	await page.getByLabel("Dataset file").setInputFiles({
		name: "results.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(
			"id,sequence\nfirst,GCGGAUUUAGCU\nsecond,ACGUACGUACGU\nthird,UUAGGCCAUGCA",
		),
	});
	await page
		.getByRole("button", { name: "Import dataset", exact: true })
		.click();
	await expect(
		page.getByRole("heading", { name: "results.csv · Record preview" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Predict", exact: true }).click();
}

const table = (page: Page) =>
	page.getByRole("table", { name: "Prediction results" });
const cells = (page: Page, row: number) =>
	table(page).getByRole("row").nth(row).getByRole("cell");
const inspector = (page: Page) =>
	page.locator('[data-slot="record-inspector"]');
/** The value under a headline or provenance label. */
const value = (scope: Locator, label: string) =>
	scope.locator(`dt:text-is("${label}") + dd`);

/** Runs a workflow or trained head and waits for its results (the description names the source). */
async function run(page: Page, choice: string, source: string) {
	await page.getByLabel("Workflow / head").selectOption(choice);
	await page.getByRole("button", { name: "Run prediction" }).click();
	await expect(page.getByText(`3 records · ${source} ·`)).toBeVisible();
}

test("each result kind shows its key values in the table and the record inspector", async ({
	page,
}) => {
	await openPredict(page);

	await run(page, "rna_classification", "RNA classification");
	await expect(cells(page, 1)).toHaveText([
		"first",
		"12 nt",
		"class A",
		/0\.875$/,
	]);
	await expect(value(inspector(page), "Top class")).toHaveText("class A");
	expect(
		await inspector(page)
			.getByRole("table", { name: "Class probabilities" })
			.locator('tbody th[scope="row"]')
			.evaluateAll((els) =>
				els.map((el) => getComputedStyle(el).fontVariantNumeric),
			),
	).not.toContain("tabular-nums");
	await expect(value(inspector(page), "Probability")).toHaveText("0.875");
	await expect(
		inspector(page)
			.getByRole("table", { name: "Class probabilities" })
			.getByRole("row"),
	).toHaveCount(3);

	await run(page, "secondary_structure", "Secondary structure");
	await expect(cells(page, 1)).toHaveText([
		"first",
		"12 nt",
		"2",
		/^1–12\s*0\.900$/,
	]);
	await expect(value(inspector(page), "Candidate pairs")).toHaveText("2");
	await expect(value(inspector(page), "Threshold")).toHaveText("0.5");
	await expect(
		inspector(page)
			.getByRole("table", { name: "Strongest candidate pairs" })
			.getByRole("row"),
	).toHaveText([/Pair/, /1–12\s*0\.900/, /2–11\s*0\.600/]);
	// The pairs are a column of ranges: tabular figures, so that they line up. The class names in the table above are names,
	// and keep their natural figures and hyphens.
	const figures = (scope: Locator) =>
		scope
			.locator('tbody th[scope="row"]')
			.evaluateAll((els) =>
				els.map((el) => getComputedStyle(el).fontVariantNumeric),
			);
	expect(
		await figures(
			inspector(page).getByRole("table", { name: "Strongest candidate pairs" }),
		),
	).toEqual(["tabular-nums", "tabular-nums"]);
	// The lookup starts on the strongest pair, 1-based.
	await expect(inspector(page).locator("output")).toHaveText(
		/Pair probability \(1, 12\)\s*0\.9$/,
	);
	await inspector(page).getByLabel("Position to").fill("11");
	await inspector(page).getByLabel("Position from").fill("2");
	await expect(inspector(page).locator("output")).toHaveText(
		/Pair probability \(2, 11\)\s*0\.6$/,
	);

	await run(page, "molecular_interface", "Molecular binding interface");
	await expect(cells(page, 2)).toHaveText([
		"second",
		"12 nt",
		"protein at 4",
		/0\.820$/,
	]);
	await expect(value(inspector(page), "Peak interface")).toHaveText("protein");
	await expect(value(inspector(page), "At position 3")).toHaveText("0.820");
	await expect(
		inspector(page).getByRole("spinbutton", { name: "Position" }),
	).toHaveValue("3");

	await page.getByLabel("Workflow / head").selectOption("mutation_effect");
	await page
		.getByLabel("Observed variants (record ID, position, ref, alt)")
		.fill("first,2,C,U\nfirst,5,A,G\nsecond,1,A,C\nthird,3,A,G");
	await run(page, "mutation_effect", "Mutation effect");
	await expect(cells(page, 1)).toHaveText([
		"first",
		"12 nt",
		"2",
		/^C2U\s*−1\.5$/,
	]);
	await expect(cells(page, 2)).toHaveText([
		"second",
		"12 nt",
		"1",
		/^A1C\s*\+0\.75$/,
	]);
	await expect(value(inspector(page), "Variants")).toHaveText("2");
	await expect(value(inspector(page), "Lowest · C2U")).toHaveText("−1.5");
	await expect(
		inspector(page)
			.getByRole("table", { name: "Variant effects" })
			.getByRole("row"),
	).toHaveText([/Variant/, /C2U\s*−1\.5/, /A5G\s*\+0\.75/]);

	await run(page, "probe:17", "Trained head #17");
	await expect(cells(page, 1)).toHaveText(["first", "12 nt", "a"]);
	await expect(inspector(page).getByText("Prediction: a")).toBeVisible();

	await run(page, "probe:18", "Trained head #18");
	await expect(cells(page, 2)).toHaveText(["second", "12 nt", "−13.5"]);
	await expect(cells(page, 2).nth(2)).toHaveClass(/text-right/);
	await expect(inspector(page).getByText("Prediction: −12.5")).toBeVisible();
	await expect(
		inspector(page).getByText(
			"Value predicted by the head trained in this project.",
		),
	).toBeVisible();
});

test("provenance shows one Device, the one the run used, and exports the same", async ({
	page,
}) => {
	await openPredict(page);
	await run(page, "rna_classification", "RNA classification");
	await page.getByRole("button", { name: "Provenance" }).click();
	const provenance = page
		.locator("dl")
		.filter({ has: page.locator('dt:text-is("Job")') });
	await expect(provenance.locator('dt:text-is("Device")')).toHaveCount(1);
	await expect(value(provenance, "Device")).toHaveText("cuda:0");
	await expect(value(provenance, "Requested device")).toHaveText("cpu");
	await expect(value(provenance, "Workflow")).toHaveText("RNA classification");
	await page.getByRole("button", { name: "Export results" }).click();
	await expect(page.getByText(/Saved to/)).toBeVisible();
	const exported = await page.evaluate(() =>
		JSON.parse(localStorage.getItem("test-export") ?? "null"),
	);
	expect(exported.device).toBe("cuda:0");
	expect(exported.requested_device).toBe("cpu");
});

test("j and k move the selection only from the page, never from the sidebar or a dialog", async ({
	page,
}) => {
	await openPredict(page);
	await run(page, "rna_classification", "RNA classification");
	const rows = table(page).getByRole("row");
	const record = page.getByRole("heading", { name: /^Record · / });
	await expect(rows.nth(1)).toHaveAttribute("aria-selected", "true");

	// From the page (nothing focused): next, next, previous.
	await page.getByRole("heading", { name: "Predict", exact: true }).click();
	await page.keyboard.press("j");
	await page.keyboard.press("j");
	await expect(record).toHaveText("Record · third");
	await page.keyboard.press("k");
	await expect(record).toHaveText("Record · second");
	await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");

	// From the sidebar.
	await page
		.getByRole("navigation", { name: "Workspace navigation" })
		.getByRole("button", { name: "Predict", exact: true })
		.focus();
	await page.keyboard.press("j");
	// Behind a dialog, with focus on one of its buttons rather than a text field.
	await page.getByRole("button", { name: /Switch project/ }).click();
	await page.getByRole("option", { name: "New project" }).click();
	await page
		.getByRole("dialog")
		.getByRole("button", { name: "Cancel" })
		.focus();
	await page.keyboard.press("j");
	await page.keyboard.press("k");
	await page.keyboard.press("k");
	// Give a wrongly delivered key time to move the selection before checking that nothing happened. The modal
	// hides the page from the accessibility tree, so check once it is closed.
	await page.waitForTimeout(300);
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(record).toHaveText("Record · second");
	await expect(rows.nth(2)).toHaveAttribute("aria-selected", "true");

	// While choosing in the setup.
	await page.getByLabel("Device", { exact: true }).focus();
	await page.keyboard.press("k");
	await page.waitForTimeout(300);
	await expect(record).toHaveText("Record · second");
});

test("workflows that cannot be loaded are not shown as loading", async ({
	page,
}) => {
	const options: FixtureOptions = { seed: "demo", fail: ["workflows"] };
	await page.addInitScript(installFixture, fixtureOptions(options));
	await page.goto("/#predict");
	await expect(
		page
			.getByRole("alert")
			.filter({ hasText: "Workflows could not be loaded" }),
	).toBeVisible();
	await expect(
		page.getByText("The workflows could not be loaded."),
	).toBeVisible();
	await expect(page.getByText("Loading workflows…")).toHaveCount(0);
	// The select names the failure instead of showing a trained head as chosen.
	await expect(
		page.getByLabel("Workflow / head").locator("option:checked"),
	).toHaveText("Workflows could not be loaded");
	await expect(
		page.getByRole("button", { name: "Run prediction" }),
	).toBeDisabled();
});

test("records that cannot be read are not shown as loading", async ({
	page,
}) => {
	const options: FixtureOptions = { seed: "demo", fail: ["records"] };
	await page.addInitScript(installFixture, fixtureOptions(options));
	await page.goto("/#predict");
	await expect(
		page.getByText("The records could not be loaded. Retry above."),
	).toBeVisible();
	await expect(page.getByText(/records · could not be loaded/)).toBeVisible();
	await expect(page.getByText("Loading records…")).toHaveCount(0);
});

test("a dataset without records says so instead of loading", async ({
	page,
}) => {
	await page.addInitScript(installFixture, {});
	await page.goto("/#projects");
	await page.getByLabel("New project name").fill("Empty project");
	await page
		.getByRole("button", { name: "Create project", exact: true })
		.click();
	await page.getByLabel("Dataset file").setInputFiles({
		name: "empty.csv",
		mimeType: "text/csv",
		buffer: Buffer.from("id,sequence\n"),
	});
	await page
		.getByRole("button", { name: "Import dataset", exact: true })
		.click();
	await page.getByRole("button", { name: "Predict", exact: true }).click();
	await expect(
		page.getByText(
			"empty.csv has no records. Import another dataset in Projects.",
		),
	).toHaveCount(2);
	await expect(page.getByText("Loading records…")).toHaveCount(0);
});
