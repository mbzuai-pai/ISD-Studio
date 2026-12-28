import { expect, type Page, test } from "@playwright/test";
import { contrast, parseColour } from "../src/design-system/colour";
import {
	type FixtureOptions,
	fixtureOptions,
	installFixture,
} from "../src/fixture/runtime";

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
	await page.addInitScript(installFixture, fixtureOptions(options));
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
		has: page.locator("dt", { hasText: new RegExp(`^${label}( |$)`) }),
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

	const spearman = metric(page, "Spearman ρ");
	await expect(spearman.locator("dd").first()).toHaveText("—");
	await expect(spearman).toContainText(
		"Not defined: the test targets or the predictions are all equal.",
	);
	const rmse = metric(page, "RMSE");
	await expect(rmse.locator("dt")).toHaveText("RMSE · lower is better");
	await expect(rmse.locator("dd").nth(1)).toHaveText(
		"0.55 below baseline 1.1Better",
	);
	const r2 = metric(page, "R²");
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

/** The result the fixture runtime stored for the newest training job. */
async function latestTraining(page: Page) {
	return page.evaluate(() => {
		const s = JSON.parse(localStorage.getItem("test-store") ?? "{}") as {
			jobs: { id: number; operation: string; result: Body | null }[];
		};
		return s.jobs
			.filter((j) => j.operation === "models.train_probe")
			.sort((a, b) => b.id - a.id)[0].result as Body & {
			warnings?: string[];
			calibration_slope?: number | null;
			split: { warnings?: string[] };
		};
	});
}

test("a group or similarity preview shows the runtime's warnings verbatim and what it kept together", async ({
	page,
}) => {
	const errors = await open(page);
	// Six distinct 100-nt records and two short motif oligos.
	const long = (k: number) => {
		let x = k * 7919;
		return Array.from({ length: 100 }, () => {
			x = (x * 1103515245 + 12345) % 2147483648;
			return "ACGU"[x >> 29];
		}).join("");
	};
	await createDataset(
		page,
		[
			"id,sequence,target,group",
			...[1, 2, 3, 4, 5, 6].map(
				(k) => `r${k},${long(k)},${k % 2 ? "a" : "b"},${k < 6 ? "g1" : "g2"}`,
			),
			"r7,UGUAAAUAGCGCAU,a,g3",
			"r8,UGUAUAUACGCGAUG,b,g4",
		].join("\n"),
	);
	const identity = page.getByLabel("Minimum aligned identity");
	const preview = page.getByRole("button", { name: "Preview split" });
	await page.getByLabel("Split strategy").selectOption("similarity");
	await expect(identity).toHaveValue("0.8");
	await expect(identity).toHaveAttribute("min", "0");
	await expect(identity).toHaveAttribute("max", "1");
	await expect(
		page.getByText(
			"Records at least this identical over the shorter sequence stay in one partition",
		),
	).toBeVisible();

	// The page accepts what the runtime accepts, above 0 and at most 1, and nothing else.
	const bound = "Use an identity above 0 and at most 1.";
	for (const value of ["0", "1.2", ""]) {
		await identity.fill(value);
		await expect(page.getByText(bound)).toBeVisible();
		await expect(preview).toBeDisabled();
		await expect(
			page.getByRole("button", { name: "Train head", exact: true }),
		).toBeDisabled();
	}

	// A low identity is the runtime's to judge: it is sent, and the refusal (HTTP 422) is shown in full.
	await identity.fill("0.5");
	await expect(page.getByText(bound)).toHaveCount(0);
	await preview.click();
	const chance = (threshold: string, risk: string) =>
		`At aligned identity >= ${threshold}, ${risk} can be linked by chance to an unrelated RNA of up to 100 nt: among random RNAs of these lengths, at least 1 pair in 1,000 reaches this identity. Chance links can join unrelated records. Raise similarity_threshold, or use the group split with family or Rfam labels.`;
	await expect(page.getByRole("alert")).toHaveText(
		`Could not preview the split7 of 8 records form one component at aligned identity >= 0.5, so the held-out partitions could only come from the remaining minority. Use the group split with family or Rfam labels, or raise similarity_threshold. ${chance("0.5", "8 of 8 records (14-100 nt)")}`,
	);

	await identity.fill("0.8");
	await preview.click();
	await expect(
		page.getByText(chance("0.8", "2 of 8 records (14-15 nt)"), {
			exact: true,
		}),
	).toBeVisible();
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(1);
	await expect(page.getByText(/^Kept together:/)).toHaveText(
		"Kept together: 3 groups, the largest 3 records",
	);
	const split = {
		strategy: "similarity",
		seed: 42,
		train_fraction: 0.7,
		validation_fraction: 0.15,
		similarity_threshold: 0.8,
	};
	const sent = await requests(page, "split");
	expect(sent.at(-1)).toEqual({
		project_id: expect.any(Number),
		dataset_id: expect.any(Number),
		...split,
	});
	expect(sent.every((body) => !("kmer_size" in body))).toBe(true);
	await page.getByRole("button", { name: "Train head", exact: true }).click();
	await expect(
		page.getByRole("heading", { name: /Held-out test metrics/ }),
	).toBeVisible();
	const [submitted] = await requests(page, "submit");
	expect((submitted.parameters as Body).split).toEqual(split);

	await page.getByLabel("Split strategy").selectOption("group");
	await preview.click();
	await expect(
		page.getByText(
			"Group 'g1' holds 5 of 8 records, so the validation and test records come almost entirely from the other groups and their metrics say little about this one.",
			{ exact: true },
		),
	).toBeVisible();
	await expect(page.getByText(/^Kept together:/)).toHaveText(
		"Kept together: 4 groups, the largest 5 records",
	);

	// A random split keeps nothing together and the fixture returns no warnings: neither line is shown.
	await page.getByLabel("Split strategy").selectOption("random");
	await preview.click();
	await expect(page.getByText(/train: \d+ · validation/)).toBeVisible();
	await expect(page.getByText(/^Kept together:/)).toHaveCount(0);
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("training warnings are shown verbatim above the metrics, and a result without them says the check is not reported", async ({
	page,
}) => {
	test.setTimeout(60_000);
	const errors = await open(page, { seed: "demo", rich: true });
	await page.goto("/#projects");
	await page.getByRole("button", { name: /Switch project/ }).click();
	await page.getByRole("option", { name: /PUM2 binding/ }).click();
	await page.getByRole("button", { name: "Train", exact: true }).click();

	// Job #5 was saved by an earlier runtime: no warnings field, no calibration slope, selected by Spearman.
	await expect(page.getByText(/Job #5/)).toBeVisible();
	await expect(page.getByText("Baseline check not reported")).toBeVisible();
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(0);
	await expect(metric(page, "calibration slope")).toHaveCount(0);
	await expect(
		page.getByText(
			/chosen by validation Spearman correlation: the earlier rule for regression heads\. This version chooses by validation loss\./,
		),
	).toBeVisible();

	// A linear head beats the baseline everywhere: an empty list shows nothing, and the slope has no direction.
	await expect(page.getByText(/Target column · numeric/)).toBeVisible();
	await page.getByLabel("Split strategy").selectOption("random");
	await page.getByRole("button", { name: "Train head", exact: true }).click();
	const slope = metric(page, "calibration slope");
	await expect(slope).toBeVisible({ timeout: 20_000 });
	const linear = await latestTraining(page);
	expect(linear.warnings).toEqual([]);
	await expect(page.getByText("Baseline check not reported")).toHaveCount(0);
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(0);
	expect(linear.calibration_slope).toBeLessThan(1);
	await expect(slope.locator("[title]")).toHaveAttribute(
		"title",
		String(linear.calibration_slope),
	);
	// No verdict: the number and one fixed explanation, for any value.
	await expect(slope.locator("dd").nth(1)).toHaveText(
		"1 is calibrated; below 1 the predictions are too spread out; above 1 too compressed; 0 or below means the predictions do not follow the targets.",
	);
	await expect(slope).not.toContainText(
		/Better|Worse|baseline|Too spread out|Too compressed|Calibrated/,
	);
	await expect(slope.locator("svg")).toHaveCount(0);
	await expect(slope.locator("dt")).toHaveText("calibration slope");
	await expect(
		page.getByText(
			/The head from epoch \d+, chosen by validation loss, was saved\./,
		),
	).toBeVisible();

	// An MLP head on a similarity split is worse than the baseline: each sentence verbatim, above the tiles, with the
	// split's own warnings.
	await page.getByLabel("Head type").selectOption("mlp");
	await page.getByLabel("Split strategy").selectOption("similarity");
	await page.getByRole("button", { name: "Train head", exact: true }).click();
	await expect(page.getByText("Split warning", { exact: true })).toBeVisible({
		timeout: 20_000,
	});
	const mlp = await latestTraining(page);
	expect(mlp.warnings?.length).toBeGreaterThan(0);
	for (const w of mlp.warnings ?? [])
		await expect(page.getByText(w, { exact: true })).toBeVisible();
	for (const w of mlp.split.warnings ?? [])
		await expect(page.getByText(w, { exact: true })).toBeVisible();
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(
		mlp.warnings?.length ?? 0,
	);
	const warning = await page
		.getByText((mlp.warnings ?? [])[0], { exact: true })
		.boundingBox();
	const firstTile = await page
		.locator("[data-slot=metric]")
		.first()
		.boundingBox();
	expect(warning?.y ?? Infinity).toBeLessThan(firstTile?.y ?? 0);
	expect(errors).toEqual([]);
});

for (const theme of ["dark", "light"] as const)
	test(`every count of the confusion matrix can be read on its cell, ${theme}`, async ({
		page,
	}) => {
		const errors = await open(page, { seed: "demo", rich: true });
		await page.addInitScript(
			(theme) => localStorage.setItem("isd-theme", theme),
			theme,
		);
		await page.goto("/#projects");
		await page.getByRole("button", { name: /Switch project/ }).click();
		await page.getByRole("option", { name: /Probe benchmark/ }).click();
		await page.getByRole("button", { name: "Jobs", exact: true }).click();
		await page
			.getByRole("row", { name: /#23\b/ })
			.getByRole("button", { name: "Open in Train" })
			.click();
		const matrix = page.getByRole("table", { name: /^Confusion matrix/ });
		await expect(matrix).toBeVisible();
		await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
		const cells = await matrix.locator("td[title]").evaluateAll((all) =>
			all.map((cell) => {
				const { color, backgroundColor } = getComputedStyle(cell);
				return {
					color,
					backgroundColor,
					title: (cell as HTMLElement).title,
				};
			}),
		);
		// Where a count is about half of its row the cell is neither dark nor light.
		expect(cells.map(({ title }) => title).join()).toMatch(/\((5\d|6[0-5])%\)/);
		const hard = cells
			.map(({ title, color, backgroundColor }) => ({
				title,
				ratio: contrast(
					parseColour(color).rgb,
					parseColour(backgroundColor).rgb,
				),
			}))
			.filter(({ ratio }) => ratio < 4.5);
		expect(hard).toEqual([]);
		expect(errors).toEqual([]);
	});
