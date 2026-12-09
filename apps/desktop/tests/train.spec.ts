import { expect, type Page, test } from "@playwright/test";
import { type FixtureOptions, installFixture } from "../src/fixture/runtime";

type Body = Record<string, unknown>;
type Call = { command: string; args: Body };

/**
 * Install the fixture, then wrap its bridge: every native call is recorded on window.calls, and `rewrite` changes
 * what the runtime answers (a regression result for finished training jobs, numeric targets for the large dataset).
 */
async function open(
	page: Page,
	options: FixtureOptions = {},
	rewrite: { regression?: Body; numericLargeTargets?: boolean } = {},
) {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.addInitScript(installFixture, options);
	await page.addInitScript((rewrite) => {
		type Job = { operation: string; status: string; result: unknown };
		const w = window as unknown as {
			calls: { command: string; args: unknown }[];
			__TAURI_INTERNALS__: {
				invoke: (command: string, args?: Body) => Promise<unknown>;
			};
		};
		w.calls = [];
		const bridge = w.__TAURI_INTERNALS__;
		const invoke = bridge.invoke.bind(bridge);
		// A finished training job answers with the given regression result instead of the fixture's classification.
		const swap = (j: Job) =>
			rewrite.regression &&
			j.operation === "models.train_probe" &&
			j.status === "succeeded"
				? { ...j, result: rewrite.regression }
				: j;
		bridge.invoke = async (command, args = {}) => {
			w.calls.push({ command, args: JSON.parse(JSON.stringify(args)) });
			const answer = await invoke(command, args);
			if (command !== "scientific_request") return answer;
			if (args.action === "job") return swap(answer as Job);
			if (args.action === "jobs") return (answer as Job[]).map(swap);
			if (args.action === "records" && rewrite.numericLargeTargets)
				return (answer as { id: string; target: unknown }[]).map((r) =>
					r.id.startsWith("large-")
						? { ...r, target: Number(r.id.slice(6)) / 1000 }
						: r,
				);
			return answer;
		};
	}, rewrite);
	return errors;
}

/** The bodies of the runtime requests for one action, in order. */
async function requests(page: Page, action: string) {
	const calls = await page.evaluate(
		() => (window as unknown as { calls: Call[] }).calls,
	);
	return calls
		.filter(
			(c) => c.command === "scientific_request" && c.args.action === action,
		)
		.map((c) => c.args.body as Body);
}

async function createDataset(page: Page, csv: string) {
	await page.goto("/#projects");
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
	await page.getByRole("button", { name: "Train", exact: true }).click();
}

const metric = (page: Page, label: string) =>
	page.locator("[data-slot=metric]").filter({
		has: page.locator("dt", { hasText: new RegExp(`^${label}\\b`) }),
	});

test("the split preview and the training request carry the chosen setup", async ({
	page,
}) => {
	const errors = await open(page);
	await createDataset(
		page,
		"id,sequence,target,split\nr1,ACGU,a,train\nr2,GCUA,b,train\nr3,ACUG,a,train\nr4,CGUA,b,train\nr5,GCUU,a,validation\nr6,AUCG,b,validation\nr7,GUUU,a,test\nr8,CCCC,b,test",
	);
	await expect(page.getByLabel("Task")).toHaveValue("classification");
	await expect(page.getByLabel("Split strategy")).toHaveValue("predefined");
	await page.getByLabel("Predictor name").fill("Loop head");
	await page.getByLabel("Head type").selectOption("mlp");
	await page.getByLabel("Device").selectOption("cpu");
	await page.getByLabel("Split strategy").selectOption("random");
	await page.getByLabel("Split seed").fill("7");
	await page.getByLabel("Train fraction").fill("0.6");
	await page.getByLabel("Validation fraction").fill("0.2");
	await page.getByRole("button", { name: "Training parameters" }).click();
	await page.getByLabel("Epochs").fill("12");
	await page.getByLabel("Learning rate").fill("0.005");
	await page.getByLabel("Hidden width").fill("16");

	await page.getByRole("button", { name: "Preview split" }).click();
	await expect(
		page.getByText("train: 4 · validation: 2 · test: 2"),
	).toBeVisible();
	const split = {
		strategy: "random",
		seed: 7,
		train_fraction: 0.6,
		validation_fraction: 0.2,
	};
	const [preview] = await requests(page, "split");
	expect(preview).toEqual({
		project_id: expect.any(Number),
		dataset_id: expect.any(Number),
		...split,
	});

	await page.getByRole("button", { name: "Train head", exact: true }).click();
	await expect(
		page.getByRole("heading", { name: "Held-out test metrics (n = 2)" }),
	).toBeVisible();
	const submitted = await requests(page, "submit");
	expect(submitted).toHaveLength(1);
	expect(submitted[0]).toEqual({
		project_id: preview.project_id,
		operation: "models.train_probe",
		device: "cpu",
		parameters: {
			dataset_id: preview.dataset_id,
			name: "Loop head",
			model: "10M-Alpha",
			task: "classification",
			architecture: "mlp",
			split,
			epochs: 12,
			learning_rate: 0.005,
			hidden_size: 16,
		},
	});
	expect(errors).toEqual([]);
});

test("a regression run shows an undefined Spearman as a dash and says which way is better", async ({
	page,
}) => {
	const errors = await open(
		page,
		{},
		{
			regression: {
				model: "10M-Alpha",
				task: "regression",
				architecture: "linear",
				artifact_id: 17,
				metrics: { mae: 0.41, rmse: 0.55, r2: 0.62, spearman: null },
				baseline: {
					predictor: "training mean target",
					value: 2.1,
					metrics: { mae: 0.92, rmse: 1.1, r2: 0, spearman: null },
				},
				predictions: [
					{ id: "r7", target: 1.2, prediction: 1.5, split: "test" },
					{ id: "r8", target: 2.8, prediction: 2.4, split: "test" },
				],
				split: {
					counts: { train: 4, validation: 2, test: 2 },
					strategy: "predefined",
					seed: 42,
					dataset_fingerprint: "fixture-dataset",
					protocol: "fixture protocol",
				},
				history: [
					{ epoch: 1, train_loss: 0.8, validation_loss: 0.7 },
					{ epoch: 2, train_loss: 0.54, validation_loss: 0.6 },
				],
				best_epoch: 2,
				selection_metric: "spearman",
			},
		},
	);
	await createDataset(
		page,
		"id,sequence,target,split\nr1,ACGU,0.5,train\nr2,GCUA,1.5,train\nr3,ACUG,2.5,train\nr4,CGUA,3.1,train\nr5,GCUU,1,validation\nr6,AUCG,2,validation\nr7,GUUU,1.2,test\nr8,CCCC,2.8,test",
	);
	await expect(page.getByLabel("Task")).toHaveValue("regression");
	await expect(
		page.getByText("Target column · numeric, 0.5 to 3.1"),
	).toBeVisible();
	await page.getByRole("button", { name: "Train head", exact: true }).click();
	await expect(
		page.getByRole("heading", { name: "Held-out test metrics (n = 2)" }),
	).toBeVisible();

	const spearman = metric(page, "spearman");
	await expect(spearman.locator("dd").first()).toHaveText("—");
	await expect(spearman).toContainText(
		"Not defined: the test targets or the predictions are all equal.",
	);
	const rmse = metric(page, "rmse");
	await expect(rmse.locator("dt")).toHaveText("rmse · lower is better");
	await expect(rmse.locator("dd").nth(1)).toHaveText(
		"0.55 below baseline 1.1Better",
	);
	const r2 = metric(page, "r2");
	await expect(r2.locator("dd").nth(1)).toHaveText(
		"0.62 above baseline 0Better",
	);
	await expect(
		page.getByRole("heading", { name: "Predicted against observed" }),
	).toBeVisible();
	expect(errors).toEqual([]);
});

test("a dataset of 300,000 numeric targets loads on Train", async ({
	page,
}) => {
	test.setTimeout(90_000);
	// Per-record values must never be spread into one call: WebKit rejects more than 65,536 arguments and V8
	// overflows its stack at a few hundred thousand, which took the whole page down.
	const errors = await open(
		page,
		{ seed: "demo", largeDataset: 300_000 },
		{ numericLargeTargets: true },
	);
	await page.goto("/#train");
	await expect(
		page
			.getByRole("complementary", { name: "Training setup" })
			.getByText("300,000 records"),
	).toBeVisible();
	await expect(page.getByText("Target column · numeric, 0 to 300")).toBeVisible(
		{ timeout: 60_000 },
	);
	await expect(page.getByLabel("Task")).toHaveValue("regression");
	await expect(
		page.getByRole("heading", { name: "This page could not be shown" }),
	).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("a split preview still in flight is dropped when the dataset changes", async ({
	page,
}) => {
	const errors = await open(page, { seed: "demo", delay: { split: 1500 } });
	await page.goto("/#train");
	const setup = page.getByRole("complementary", { name: "Training setup" });
	await expect(setup.getByText("Target column · 5 classes")).toBeVisible();
	await page.getByRole("button", { name: "Preview split" }).click();
	await page.getByLabel("Active dataset").click();
	await page.getByRole("option", { name: /holdout-2026/ }).click();
	await expect(setup.getByText("holdout-2026.fasta")).toBeVisible();
	await expect(page.getByText("Training needs a target column")).toBeVisible();
	// Wait past the delayed answer for rfam-pilot.csv: its counts must not appear under the new dataset.
	await page.waitForTimeout(2000);
	await expect(setup.getByText(/train: \d+ · validation/)).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Preview split" }),
	).toBeDisabled();
	expect(errors).toEqual([]);
});

test("a dataset with no records says so instead of loading for ever", async ({
	page,
}) => {
	const errors = await open(page);
	await createDataset(page, "id,sequence,target\n");
	await expect(page.getByText("This dataset has no records")).toBeVisible();
	await expect(page.getByText("The dataset has no records.")).toBeVisible();
	await expect(page.getByText("Loading the dataset's records…")).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: "Train head", exact: true }),
	).toBeDisabled();
	expect(errors).toEqual([]);
});
