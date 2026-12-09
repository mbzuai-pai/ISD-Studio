import { expect, type Page, test } from "@playwright/test";
import { type FixtureOptions, installFixture } from "../src/fixture/runtime";

// The Compare page against the demo workspace. Project 4 ("Probe benchmark") holds six finished training jobs
// (#21–#26) and comparisons #27–#31; the fixture computes each comparison from the training jobs' held-out
// predictions, so the expected numbers are read from its stored results.

const NOT_COMPARABLE =
	"Select jobs for the same task, dataset and complete held-out IDs and targets";

type Call = { command: string; args: Record<string, unknown> };
type Primary = {
	estimate: number;
	interval: number[];
	difference: number;
	difference_interval: number[];
};
type Result = {
	test_count: number;
	warnings: string[];
	bootstrap: Record<string, string | number>;
	artifact_ids: Record<string, number>;
	candidates: {
		job_id: number;
		primary: Primary;
		metrics: Record<string, number | null>;
	}[];
};

/** Opens Compare on the demo workspace with `project` active, recording every native call. */
async function open(page: Page, project = 4) {
	const demo: FixtureOptions = { seed: "demo" };
	await page.addInitScript(installFixture, demo);
	await page.addInitScript((id) => {
		localStorage.setItem("isd-project", String(id));
		const w = window as unknown as {
			calls: Call[];
			__TAURI_INTERNALS__: {
				invoke: (command: string, args?: Record<string, unknown>) => unknown;
			};
		};
		w.calls = [];
		const bridge = w.__TAURI_INTERNALS__;
		const invoke = bridge.invoke.bind(bridge);
		bridge.invoke = (command, args = {}) => {
			w.calls.push({ command, args: JSON.parse(JSON.stringify(args)) });
			return invoke(command, args);
		};
	}, project);
	await page.goto("/#compare");
}

function calls(page: Page, command: string, action: string | null = null) {
	return page.evaluate(
		([command, action]) =>
			(window as unknown as { calls: Call[] }).calls.filter(
				(c) =>
					c.command === command &&
					(action === null || c.args.action === action),
			),
		[command, action] as const,
	);
}

function result(page: Page, id: number): Promise<Result> {
	return page.evaluate(
		(id) =>
			JSON.parse(localStorage.getItem("test-store") ?? "{}").jobs.find(
				(j: { id: number }) => j.id === id,
			).result,
		id,
	);
}

const head = (page: Page, id: number) =>
	page.getByRole("checkbox", { name: new RegExp(`^#${id} `) });
const status = (page: Page, id: number) =>
	page.getByRole("region", { name: `Job ${id} status` });

async function openJob(page: Page, id: number) {
	await page.getByRole("button", { name: "Jobs", exact: true }).click();
	await page
		.getByRole("row", { name: new RegExp(`#${id}\\b`) })
		.getByRole("button", { name: "Open in Compare" })
		.click();
	await expect(status(page, id)).toBeVisible();
}

// The page's number format, written out independently: four significant digits, a true minus sign, a plus sign on
// positive differences.
const num = (n: number) => String(Number(n.toPrecision(4))).replace("-", "−");
const diff = (n: number) => (n > 0 ? `+${num(n)}` : num(n));
const span = (v: number[], f = num) => `[${f(v[0])}, ${f(v[1])}]`;

test("Compare opens from its hash, the sidebar, ⌘7, the command palette and Train's empty state", async ({
	page,
}) => {
	await open(page, 1);
	const title = page.getByRole("heading", { name: "Compare", exact: true });
	await expect(title).toBeVisible();
	await page.getByRole("button", { name: "Jobs", exact: true }).click();
	await page.getByRole("heading", { name: "Jobs", exact: true }).click();
	await page.keyboard.press("ControlOrMeta+7");
	await expect(page).toHaveURL(/#compare$/);
	await expect(title).toBeVisible();
	await page.getByRole("button", { name: "Projects", exact: true }).click();
	await page.keyboard.press("ControlOrMeta+k");
	await page.keyboard.type("compare");
	await expect(page.getByRole("option", { name: /^Compare/ })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/#compare$/);
	await page.getByRole("button", { name: "Projects", exact: true }).click();
	await page.getByRole("button", { name: "Compare", exact: true }).click();
	await expect(title).toBeVisible();
});

test("a project without two finished heads has nothing to compare", async ({
	page,
}) => {
	await open(page, 1);
	await expect(page.getByText("Nothing to compare yet")).toBeVisible();
	await expect(
		page.getByText("No finished probe-training jobs yet."),
	).toBeVisible();
	await expect(
		page.getByRole("button", { name: "Compare heads" }),
	).toBeDisabled();
	await page.getByRole("button", { name: "Go to Train" }).click();
	await expect(page).toHaveURL(/#train$/);
});

test("a selection that is not comparable shows the runtime's refusal before anything is submitted", async ({
	page,
}) => {
	await open(page);
	// #31 is shown, with its three heads selected. Swap two of them for heads on another test set and task.
	await expect(head(page, 23)).toBeChecked();
	await head(page, 22).click();
	await head(page, 23).click();
	await head(page, 26).click();
	const refusal = page.getByRole("status").filter({ hasText: NOT_COMPARABLE });
	await expect(refusal).toContainText(
		"Job #26 differs from reference job #21 in held-out IDs.",
	);
	const run = page.getByRole("button", { name: "Compare heads" });
	await expect(run).toBeDisabled();
	await expect(page.getByText("These jobs cannot be compared.")).toBeVisible();
	await head(page, 24).click();
	await expect(refusal).toContainText(
		"Job #24 differs from reference job #21 in task, dataset, held-out IDs.",
	);
	// Every other job is checked against the reference, whichever it is.
	await page.getByLabel("Reference job", { exact: true }).selectOption("26");
	await expect(refusal).toContainText(
		"Job #21 differs from reference job #26 in held-out IDs.",
	);
	await head(page, 24).click();
	await head(page, 26).click();
	await expect(refusal).toHaveCount(0);
	await expect(
		page.getByText("Select at least one more training job."),
	).toBeVisible();
	await expect(run).toBeDisabled();
	await page.keyboard.press("ControlOrMeta+Enter");
	expect(await calls(page, "scientific_request", "submit")).toEqual([]);
});

test("submits bench.compare with the reference first and only the options the user set", async ({
	page,
}) => {
	await open(page);
	await expect(head(page, 23)).toBeChecked();
	// The setup shows how #31 was made; clear its name and use records to submit the runtime's defaults.
	await expect(page.getByLabel("Report name")).toHaveValue(
		"Rfam families · group resampling",
	);
	await page.getByLabel("Report name").fill("");
	await page.getByLabel("Resampling unit").selectOption("record");
	await page.getByRole("button", { name: "Compare heads" }).click();
	await expect(status(page, 32)).toBeVisible();
	expect(
		(await calls(page, "scientific_request", "submit")).map((c) => c.args.body),
	).toEqual([
		{
			project_id: 4,
			operation: "bench.compare",
			device: "cpu",
			parameters: {
				job_ids: [21, 22, 23],
				bootstrap_seed: 42,
				bootstrap_unit: "record",
			},
		},
	]);

	await page.getByLabel("Reference job", { exact: true }).selectOption("23");
	await page.getByLabel("Report name").fill("  QA comparison ");
	for (const seed of ["4.5", "9007199254740993"]) {
		await page.getByLabel("Bootstrap seed").fill(seed);
		await expect(page.getByText("Use a whole number.")).toBeVisible();
	}
	await expect(
		page.getByRole("button", { name: "Compare heads" }),
	).toBeDisabled();
	await page.getByLabel("Bootstrap seed").fill("7");
	await page.getByLabel("Resampling unit").selectOption("group");
	// The run shortcut submits from inside the form.
	await page.getByLabel("Bootstrap seed").press("ControlOrMeta+Enter");
	await expect(status(page, 33)).toBeVisible();
	const submits = await calls(page, "scientific_request", "submit");
	expect(submits).toHaveLength(2);
	expect(submits[1].args.body).toEqual({
		project_id: 4,
		operation: "bench.compare",
		device: "cpu",
		parameters: {
			job_ids: [23, 21, 22],
			name: "QA comparison",
			bootstrap_seed: 7,
			bootstrap_unit: "group",
		},
	});
	await expect(status(page, 33)).toContainText("succeeded");
	await expect(
		page.getByRole("heading", { name: "QA comparison" }),
	).toBeVisible();
	await expect(
		page
			.getByRole("table", { name: "Held-out accuracy by job" })
			.getByRole("row"),
	).toHaveCount(4);
});

test("a finished comparison shows its values, method and every warning as the result states them", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 31)).toContainText("succeeded");
	const r = await result(page, 31);
	expect(r.warnings).toHaveLength(1);
	for (const w of r.warnings)
		await expect(page.getByText(w, { exact: true })).toBeVisible();

	const table = page.getByRole("table", { name: "Held-out accuracy by job" });
	await expect(table.getByRole("columnheader")).toHaveText([
		"Job",
		"Head",
		"accuracy",
		"95% interval",
		"Difference",
		"95% interval",
		"n",
	]);
	await expect(table.getByRole("row")).toHaveCount(1 + r.candidates.length);
	for (const c of r.candidates) {
		const cells = table
			.getByRole("row", { name: new RegExp(`^#${c.job_id}\\b`) })
			.getByRole("cell");
		const p = c.primary;
		const reference = c.job_id === 21;
		await expect(cells.nth(2)).toHaveText(num(p.estimate));
		await expect(cells.nth(2).getByTitle(String(p.estimate))).toBeVisible();
		await expect(cells.nth(3)).toHaveText(span(p.interval));
		await expect(cells.nth(4)).toHaveText(
			reference ? "reference" : diff(p.difference),
		);
		await expect(cells.nth(5)).toHaveText(
			reference ? "" : span(p.difference_interval, diff),
		);
		await expect(cells.nth(6)).toHaveText(String(r.test_count));
	}
	const metrics = page.getByRole("table", {
		name: "All held-out metrics by job",
	});
	for (const c of r.candidates) {
		const cells = metrics
			.getByRole("row", { name: new RegExp(`^#${c.job_id}\\b`) })
			.getByRole("cell");
		await expect(cells.nth(3)).toHaveText(num(Number(c.metrics.accuracy)));
		await expect(cells.nth(4)).toHaveText(num(Number(c.metrics.macro_f1)));
	}
	const method = page.getByLabel("Interval method");
	await expect(method.getByRole("term")).toHaveText([
		"Method",
		"Confidence level",
		"Resampling unit",
		"Units",
		"Replicates",
		"Bootstrap seed",
		"Difference",
	]);
	await expect(method.getByRole("definition")).toHaveText([
		"paired percentile bootstrap",
		"95%",
		"group",
		"6",
		"1,000",
		"42",
		"candidate minus reference",
	]);
	await expect(page.getByText("of 32 eligible")).toBeVisible();
	await expect(
		page.getByRole("img", { name: /accuracy by job, with intervals/ }),
	).toBeVisible();
});

test("the confidence level and method come from the result, not from the page", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 31)).toContainText("succeeded");
	await page.addInitScript(() => {
		// Runs after the fixture on the next load: restate #31 with another level, method and warnings.
		const store = JSON.parse(localStorage.getItem("test-store") ?? "{}");
		const job = store.jobs?.find((j: { id: number }) => j.id === 31);
		if (job?.result) {
			job.result.bootstrap.confidence = 0.9;
			job.result.bootstrap.method = "fixture method";
			job.result.warnings = ["First caveat.", "Second caveat."];
			localStorage.setItem("test-store", JSON.stringify(store));
		}
	});
	await page.reload();
	await expect(status(page, 31)).toContainText("succeeded");
	await expect(
		page
			.getByRole("table", { name: "Held-out accuracy by job" })
			.getByRole("columnheader"),
	).toContainText(["90% interval", "90% interval"]);
	await expect(page.getByText("95%")).toHaveCount(0);
	await expect(
		page.getByLabel("Interval method").getByRole("definition").first(),
	).toHaveText("fixture method");
	await expect(page.getByText("90% fixture method")).toBeVisible();
	await expect(page.getByText("First caveat.", { exact: true })).toBeVisible();
	await expect(page.getByText("Second caveat.", { exact: true })).toBeVisible();
});

test("a record comparison with enough units shows its warnings and method as returned", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 27);
	const r = await result(page, 27);
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(
		r.warnings.length,
	);
	for (const w of r.warnings)
		await expect(page.getByText(w, { exact: true })).toBeVisible();
	await expect(
		page.getByLabel("Interval method").getByRole("definition"),
	).toHaveText([
		"paired percentile bootstrap",
		"95%",
		"record",
		"32",
		"1,000",
		"42",
		"candidate minus reference",
	]);
});

/** Rewrites a stored comparison result, as another runtime would have stored it, and reloads the page. */
async function restate(
	page: Page,
	id: number,
	patch: Record<string, unknown>,
	drop: string[] = [],
) {
	await page.evaluate(
		([id, patch, drop]) => {
			const store = JSON.parse(localStorage.getItem("test-store") ?? "{}");
			const job = store.jobs.find((j: { id: number }) => j.id === id);
			Object.assign(job.result, patch);
			for (const key of drop) delete job.result[key];
			localStorage.setItem("test-store", JSON.stringify(store));
		},
		[id, patch, drop] as const,
	);
	await page.reload();
	await expect(status(page, id)).toContainText("succeeded");
}

test("no warnings shows no caveat, and a result from an older runtime points to report.md", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 31)).toContainText("succeeded");
	await restate(page, 31, { warnings: [] });
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(0);
	await expect(page.getByText("Caveats are in the report")).toHaveCount(0);
	await restate(page, 31, {}, ["warnings"]);
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(0);
	await expect(page.getByText("Caveats are in the report")).toBeVisible();
	await expect(page.getByText(/predates caveat reporting/)).toContainText(
		"report.md",
	);
});

test("a regression comparison reports RMSE and the regression metrics", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 28);
	const r = await result(page, 28);
	for (const w of r.warnings)
		await expect(page.getByText(w, { exact: true })).toBeVisible();
	const table = page.getByRole("table", { name: "Held-out RMSE by job" });
	for (const c of r.candidates) {
		const cells = table
			.getByRole("row", { name: new RegExp(`^#${c.job_id}\\b`) })
			.getByRole("cell");
		await expect(cells.nth(2)).toHaveText(num(c.primary.estimate));
		await expect(cells.nth(3)).toHaveText(span(c.primary.interval));
	}
	const metrics = page.getByRole("table", {
		name: "All held-out metrics by job",
	});
	await expect(metrics.getByRole("columnheader")).toHaveText([
		"Job",
		"Backbone",
		"Split / seed",
		"MAE",
		"RMSE",
		"R²",
		"Spearman ρ",
		"n",
	]);
	for (const c of r.candidates) {
		const cells = metrics
			.getByRole("row", { name: new RegExp(`^#${c.job_id}\\b`) })
			.getByRole("cell");
		for (const [k, key] of ["mae", "rmse", "r2", "spearman"].entries())
			await expect(cells.nth(3 + k)).toHaveText(
				c.metrics[key] == null ? "—" : num(Number(c.metrics[key])),
			);
	}
});

test("says which way is better, in Train's words, without reading a sign the result does not define", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 31)).toContainText("succeeded");
	const tile = page.locator('[data-slot="metric"]', {
		hasText: "Primary metric",
	});
	const chart = page.getByRole("img", { name: /by job, with intervals/ });
	await expect(tile).toHaveText("Primary metricaccuracyhigher is better");
	await expect(
		page.getByText(
			"Higher is better for accuracy: a positive difference means a higher accuracy than the reference.",
		),
	).toBeVisible();
	await expect(
		page.getByText("Higher is better for Accuracy and Macro-F1."),
	).toBeVisible();
	await expect(
		chart.locator("text").filter({ hasText: /^higher is better$/ }),
	).toHaveCount(2);

	await openJob(page, 28);
	await expect(tile).toHaveText("Primary metricRMSElower is better");
	await expect(
		page.getByText(
			"Lower is better for RMSE: a negative difference means a lower RMSE than the reference.",
		),
	).toBeVisible();
	await expect(
		page.getByText(
			"Lower is better for MAE and RMSE; higher is better for R² and Spearman ρ.",
		),
	).toBeVisible();
	await expect(
		chart.locator("text").filter({ hasText: /^lower is better$/ }),
	).toHaveCount(2);
	await expect(chart.locator("desc")).toContainText(
		"For RMSE, lower is better.",
	);

	// Another definition of the difference: the direction stays, the sign is not read for it. (A reload shows the
	// latest comparison, #31.)
	await restate(page, 31, {
		bootstrap: { ...(await result(page, 31)).bootstrap, difference: "other" },
	});
	await expect(
		page.getByText(/Higher is better for accuracy\.$/),
	).toBeVisible();
	await expect(page.getByText(/positive difference/)).toHaveCount(0);
	// No metric named: nothing is claimed about the primary metric.
	await restate(page, 31, {}, ["primary_metric"]);
	await expect(tile).toHaveText("Primary metricprimary metric");
	await expect(
		chart.locator("text").filter({ hasText: /is better$/ }),
	).toHaveCount(0);
});

test("running, failed and cancelled comparisons show their state", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 29);
	await expect(status(page, 29)).toContainText("failed");
	await expect(status(page, 29).getByRole("alert")).toHaveText(NOT_COMPARABLE);
	await expect(page.getByRole("table")).toHaveCount(0);
	// The failed job's heads are selected again, so the setup says why.
	await expect(
		page.getByRole("status").filter({ hasText: NOT_COMPARABLE }),
	).toContainText("Job #26 differs from reference job #21 in held-out IDs.");

	await openJob(page, 30);
	await expect(status(page, 30)).toContainText("running");
	await expect(status(page, 30)).toContainText(
		"Pairing held-out IDs and targets",
	);
	await expect(page.getByText("Comparing heads")).toBeVisible();
	await page.getByRole("button", { name: "Cancel job" }).click();
	await page.getByRole("button", { name: "Stop job" }).click();
	await expect(status(page, 30)).toContainText("cancelled");
	await expect(page.getByText("Comparing heads")).toHaveCount(0);
});

test("exports the four report files of the shown comparison by their artifact IDs", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 31)).toContainText("succeeded");
	const r = await result(page, 31);
	await page.getByRole("heading", { name: "Compare", exact: true }).click();
	await page.keyboard.press("ControlOrMeta+e");
	await expect(
		page.getByText("Saved to Downloads/isd-studio-comparison"),
	).toBeVisible();
	expect(
		(await calls(page, "export_comparison_report")).map((c) => c.args),
	).toEqual([
		{
			projectId: 4,
			reportId: r.artifact_ids.report,
			metricsId: r.artifact_ids.metrics,
			predictionsId: r.artifact_ids.predictions,
			figureId: r.artifact_ids.figure,
		},
	]);
	await expect(
		page.getByRole("list", { name: "Report files" }).getByRole("listitem"),
	).toHaveText([
		/report\.md.*artifact \d+/,
		/metrics\.json.*artifact \d+/,
		/predictions\.csv.*artifact \d+/,
		/figure\.svg.*artifact \d+/,
	]);
});

test("reopening a comparison whose heads are gone says so and does not pass the rest off as the same comparison", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 31)).toContainText("succeeded");
	// As if #27's reference were no longer a finished training job of this project.
	await page.evaluate(() => {
		const store = JSON.parse(localStorage.getItem("test-store") ?? "{}");
		const job = store.jobs.find((j: { id: number }) => j.id === 27);
		job.parameters.job_ids = [99, 21, 22];
		localStorage.setItem("test-store", JSON.stringify(store));
	});
	await page.reload();
	await openJob(page, 27);
	const notice = page
		.getByRole("status")
		.filter({ hasText: "Not every head of job #27 is available" });
	await expect(notice).toContainText(
		"#99 is no longer a finished training job in this project",
	);
	await expect(head(page, 21)).toBeChecked();
	await expect(head(page, 22)).toBeChecked();
	await expect(head(page, 23)).not.toBeChecked();
	await expect(page.getByLabel("Reference job", { exact: true })).toHaveValue(
		"21",
	);
	// Its name is not reused for what would be a different comparison.
	await expect(page.getByLabel("Report name")).toHaveValue("");
	await expect(
		page.getByText(
			"Compares 2 heads against job #21. Not the same heads as job #27.",
		),
	).toBeVisible();
	await page.getByRole("button", { name: "Compare heads" }).click();
	await expect(status(page, 32)).toBeVisible();
	const submits = await calls(page, "scientific_request", "submit");
	expect(submits.map((c) => c.args.body)).toEqual([
		{
			project_id: 4,
			operation: "bench.compare",
			device: "cpu",
			parameters: {
				job_ids: [21, 22],
				bootstrap_seed: 42,
				bootstrap_unit: "record",
			},
		},
	]);
	// The new comparison has all its heads: no notice.
	await expect(notice).toHaveCount(0);
});
