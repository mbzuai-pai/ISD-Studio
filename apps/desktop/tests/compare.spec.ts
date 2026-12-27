import { expect, type Page, test } from "@playwright/test";
import { fixtureOptions, installFixture } from "../src/fixture/runtime";

// The Compare page against the demo workspace. Project 4 ("Probe benchmark") holds ten finished training jobs
// (#21–#30) and comparisons #31–#40, whose results the fixture recorded from the runtime's own comparison code
// (scripts/record_comparisons.py), so the expected values are read from the stored results:
//   #40 three heads by record: 95% intervals for scores and differences, two unadjusted p-values
//   #39 the same heads by family: 95% intervals for scores, conservative 95% intervals for differences
//   #38 heads whose similarity split was saved without units: records as a fallback
//   #37 records requested on a similarity split, #36 its units: one holds most of the records
//   #35 groups requested on six records in three clusters: too few effective units
//   #34 six records: score intervals withheld, approximate difference intervals
//   #33 running, #32 failed (not comparable), #31 stored by Studio 0.5 with a bootstrap block

const NOT_COMPARABLE =
	"Select jobs for the same task, dataset and complete held-out IDs and targets";

type Call = { command: string; args: Record<string, unknown> };
type Primary = {
	estimate: number;
	interval: number[] | null;
	difference: number;
	difference_interval: number[] | null;
	p_value: number | null;
	p_value_exact: boolean | null;
	smallest_p: number | null;
	differing_units: number | null;
};
type Evidence = {
	method: string;
	status: string;
	level: number | null;
	conservative: boolean;
	withheld_because: string | null;
	simulated_effective_units: number | null;
	simulated_coverage: number[] | null;
};
type Result = {
	test_count: number;
	warnings: string[];
	uncertainty: {
		unit: string;
		unit_rule: string | null;
		units: number;
		records: number;
		effective_units: number;
		largest_share: number;
		seed: number;
		estimate: Evidence;
		difference: Evidence & {
			definition: string;
			test: Record<string, string | number>;
		};
	};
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
	await page.addInitScript(installFixture, fixtureOptions({ seed: "demo" }));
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
const scores = (page: Page, metric: string) =>
	page.getByRole("table", { name: `Held-out ${metric} by job` });
const differences = (page: Page, reference: number) =>
	page.getByRole("table", {
		name: `Differences from reference job #${reference}`,
	});
const row = (table: ReturnType<Page["getByRole"]>, job: number) =>
	table.getByRole("row", { name: new RegExp(`^#${job}\\b`) }).getByRole("cell");
/** The definitions of one group of the method block ("Analysis unit", "Paired test", ...). */
const group = (page: Page, name: string) =>
	page.getByLabel(name, { exact: true }).getByRole("definition");
/** The whiskers the chart draws: three lines per interval. */
const whiskers = (page: Page) =>
	page
		.getByRole("img", { name: /by job, with intervals/ })
		.locator('line[stroke="var(--ramp-4)"]');

async function openJob(page: Page, id: number) {
	await page.getByRole("button", { name: "Jobs", exact: true }).click();
	await page
		.getByRole("row", { name: new RegExp(`#${id}\\b`) })
		.getByRole("button", { name: "Open in Compare" })
		.click();
	await expect(status(page, id)).toBeVisible();
}

// The page's number formats, written out independently: four significant digits, a true minus sign, a plus sign on
// positive differences; p-values with three significant digits (report.md's "{:.3g}"); shares and coverages as
// percentages with one decimal; effective units truncated to one decimal.
const num = (n: number) => String(Number(n.toPrecision(4))).replace("-", "−");
const diff = (n: number) => (n > 0 ? `+${num(n)}` : num(n));
const span = (v: number[], f = num) => `[${f(v[0])}, ${f(v[1])}]`;
const pv = (n: number) => String(Number(n.toPrecision(3)));
const pct = (n: number, round = Math.round) =>
	`${(round(n * 1000 + 1e-9) / 10).toFixed(1)}`;
// The runtime rounds the lower end of a coverage range down.
const coverage = (e: Evidence) =>
	e.simulated_coverage
		? `${pct(e.simulated_coverage[0], Math.floor)}–${pct(e.simulated_coverage[1])}% of test sets with ${e.simulated_effective_units} or more effective units`
		: "—";

/** Every warning of the result is on the page, word for word, and nothing else is shown as one. */
async function warningsShown(page: Page, r: Result) {
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(
		r.warnings.length,
	);
	for (const w of r.warnings)
		await expect(page.getByText(w, { exact: true })).toBeVisible();
}

/**
 * No level is claimed anywhere in the tables or the method block: no whole-number percentage such as "95%" or "90%".
 * Measured shares and coverages ("58.3%", "92.1–95.6%") have one decimal and are allowed.
 */
async function noLevelClaimed(page: Page, metric: string, reference: number) {
	const level = /(?<![\d.])\d+%/;
	for (const part of [
		scores(page, metric),
		differences(page, reference),
		...[
			"Analysis unit",
			"Paired test",
			"Score intervals",
			"Difference intervals",
		].map((name) => page.getByLabel(name, { exact: true })),
	])
		await expect(part).not.toContainText(level);
	await expect(page.getByText(/nominal/)).toHaveCount(0);
}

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

test("the command palette stays when it is opened before the browser has told of the page's new hash", async ({
	page,
}) => {
	await open(page, 1);
	const told = page.evaluate(
		() =>
			new Promise((resolve) =>
				window.addEventListener("hashchange", () => setTimeout(resolve, 0), {
					once: true,
				}),
			),
	);
	// In one step, so that the browser has no time to tell of the first before the second.
	await page
		.getByRole("button", { name: "Projects", exact: true })
		.evaluate((to) => {
			(to as HTMLElement).click();
			window.dispatchEvent(
				new KeyboardEvent("keydown", { key: "k", ctrlKey: true }),
			);
		});
	await told;
	await expect(page).toHaveURL(/#projects$/);
	await expect(
		page.getByRole("dialog", { name: "Search workspace" }),
	).toBeVisible();
	// Back is another page than the one shown, and there it goes.
	await page.goBack();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(
		page.getByRole("heading", { name: "Compare", exact: true }),
	).toBeVisible();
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
	// #40 is shown, with its three heads selected. Swap two of them for heads on another test set and task.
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

test("submits bench.compare with the unit of analysis and the seed, the reference first, and no bootstrap fields", async ({
	page,
}) => {
	await open(page);
	await expect(head(page, 23)).toBeChecked();
	// The unit control offers the runtime's three choices, each with its line from the docs; it starts on the split.
	const unit = page.getByLabel("Unit of analysis");
	await expect(unit.locator("option")).toHaveText([
		"Follow the split",
		"Records",
		"Groups",
	]);
	await expect(unit).toHaveValue("split");
	const hints = {
		split:
			"A unit is a group of held-out records that the split kept together, or a single record.",
		record: "Treats every held-out record as independent.",
		group:
			"Uses the imported group labels and requires one for every held-out record.",
	};
	for (const [value, hint] of Object.entries(hints)) {
		await unit.selectOption(value);
		await expect(page.getByText(hint, { exact: true })).toBeVisible();
	}
	await unit.selectOption("split");
	await expect(
		page.getByText(
			"Seeds the random sign patterns of the test when it is not exact.",
		),
	).toBeVisible();
	// The setup shows how #40 was made; clear its name to submit the runtime's default name.
	await expect(page.getByLabel("Report name")).toHaveValue(
		"Rfam families · three heads",
	);
	await page.getByLabel("Report name").fill("");
	await page.getByRole("button", { name: "Compare heads" }).click();
	await expect(status(page, 41)).toBeVisible();
	expect(
		(await calls(page, "scientific_request", "submit")).map((c) => c.args.body),
	).toEqual([
		{
			project_id: 4,
			operation: "bench.compare",
			device: "cpu",
			parameters: { job_ids: [21, 22, 23], unit: "split", seed: 42 },
		},
	]);

	await page.getByLabel("Reference job", { exact: true }).selectOption("23");
	await page.getByLabel("Report name").fill("  QA comparison ");
	for (const seed of ["4.5", "9007199254740993"]) {
		await page.getByLabel("Seed", { exact: true }).fill(seed);
		await expect(page.getByText("Use a whole number.")).toBeVisible();
	}
	await expect(
		page.getByRole("button", { name: "Compare heads" }),
	).toBeDisabled();
	await expect(page.getByText("Enter a whole-number seed.")).toBeVisible();
	await page.getByLabel("Seed", { exact: true }).fill("7");
	await unit.selectOption("group");
	// The run shortcut submits from inside the form.
	await page.getByLabel("Seed", { exact: true }).press("ControlOrMeta+Enter");
	await expect(status(page, 42)).toBeVisible();
	const submits = await calls(page, "scientific_request", "submit");
	expect(submits).toHaveLength(2);
	expect(submits[1].args.body).toEqual({
		project_id: 4,
		operation: "bench.compare",
		device: "cpu",
		parameters: {
			job_ids: [23, 21, 22],
			name: "QA comparison",
			unit: "group",
			seed: 7,
		},
	});
	for (const s of submits)
		expect(
			Object.keys(
				(s.args.body as { parameters: Record<string, unknown> }).parameters,
			).filter((k) => k.startsWith("bootstrap")),
		).toEqual([]);
	await expect(status(page, 42)).toContainText("succeeded");
	await expect(
		page.getByRole("heading", { name: "QA comparison" }),
	).toBeVisible();
	await expect(scores(page, "accuracy").getByRole("row")).toHaveCount(4);
	// The result states the seed the request carried.
	expect((await result(page, 42)).uncertainty.seed).toBe(7);
	await expect(group(page, "Paired test").last()).toHaveText("7");
});

test("labelled intervals: 95% headers from the result, the paired test beside each difference, and the method", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 40)).toContainText("succeeded");
	const r = await result(page, 40);
	const u = r.uncertainty;
	expect([u.estimate.status, u.difference.status]).toEqual([
		"labelled",
		"labelled",
	]);
	await warningsShown(page, r);
	await expect(
		page.getByText(
			"The 2 p-values and difference intervals are not adjusted for comparing 2 candidates with one reference.",
			{ exact: true },
		),
	).toBeVisible();

	const table = scores(page, "accuracy");
	await expect(table.getByRole("columnheader")).toHaveText([
		"Job",
		"Head",
		"accuracy",
		"95% interval",
		"n",
	]);
	await expect(table.getByRole("row")).toHaveCount(1 + r.candidates.length);
	for (const c of r.candidates) {
		const cells = row(table, c.job_id);
		await expect(cells.nth(2)).toHaveText(num(c.primary.estimate));
		await expect(
			cells.nth(2).getByTitle(String(c.primary.estimate)),
		).toBeVisible();
		await expect(cells.nth(3)).toHaveText(span(c.primary.interval ?? []));
		await expect(cells.nth(4)).toHaveText(String(r.test_count));
	}
	const paired = differences(page, 21);
	await expect(paired.getByRole("columnheader")).toHaveText([
		"Job",
		"Difference",
		"95% interval",
		"p (sign-flip)",
		"Smallest possible p",
		"Units that differ",
	]);
	// The reference has no difference of its own to test: only the candidates are listed.
	await expect(paired.getByRole("row")).toHaveCount(r.candidates.length);
	for (const c of r.candidates.slice(1)) {
		const p = c.primary;
		const cells = row(paired, c.job_id);
		await expect(cells.nth(1)).toHaveText(diff(p.difference));
		await expect(cells.nth(2)).toHaveText(
			span(p.difference_interval ?? [], diff),
		);
		expect(p.p_value_exact).toBe(true);
		await expect(cells.nth(3)).toHaveText(`${pv(p.p_value ?? NaN)}exact`);
		await expect(cells.nth(3).getByTitle(String(p.p_value))).toBeVisible();
		await expect(cells.nth(4)).toHaveText(pv(p.smallest_p ?? NaN));
		await expect(cells.nth(5)).toHaveText(String(p.differing_units));
	}
	// Nothing beyond its label is said about a p-value.
	await expect(page.getByText(/significan/i)).toHaveCount(0);

	await expect(group(page, "Analysis unit")).toHaveText([
		"record",
		"Followed the split",
		"—",
		"32",
		"32",
		"32",
		`${pct(u.largest_share)}% of records`,
	]);
	await expect(group(page, "Paired test")).toHaveText([
		`${u.difference.test.method} (${u.difference.test.alternative})`,
		String(u.difference.test.null_hypothesis),
		String(u.difference.test.statistic),
		"Exact for real-valued differences up to 30 differing units; beyond that, 10,000 random sign patterns",
		"42",
	]);
	await expect(group(page, "Score intervals")).toHaveText([
		u.estimate.method,
		"95% interval",
		coverage(u.estimate),
	]);
	await expect(group(page, "Difference intervals")).toHaveText([
		"candidate minus reference",
		u.difference.method,
		"95% interval",
		coverage(u.difference),
	]);
	// Three scores and two differences, each with its interval.
	await expect(whiskers(page)).toHaveCount(15);
	const chart = page.getByRole("img", {
		name: /accuracy by job, with intervals/,
	});
	await expect(
		chart.locator("text").filter({ hasText: /95% intervals$/ }),
	).toHaveText([
		"higher is better · 95% intervals",
		"higher is better · 95% intervals",
	]);
	await expect(page.getByText("of 32 eligible")).toBeVisible();
});

test("conservative intervals say so beside their level, and nothing more", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 39);
	const r = await result(page, 39);
	const u = r.uncertainty;
	expect([u.estimate.conservative, u.difference.conservative]).toEqual([
		false,
		true,
	]);
	await warningsShown(page, r);
	await expect(
		scores(page, "accuracy").getByRole("columnheader").nth(3),
	).toHaveText("95% interval");
	const paired = differences(page, 21);
	await expect(paired.getByRole("columnheader").nth(2)).toHaveText(
		"95% interval, conservative",
	);
	for (const c of r.candidates.slice(1))
		await expect(row(paired, c.job_id).nth(2)).toHaveText(
			span(c.primary.difference_interval ?? [], diff),
		);
	await expect(group(page, "Score intervals").nth(1)).toHaveText(
		"95% interval",
	);
	await expect(group(page, "Difference intervals").nth(2)).toHaveText(
		"95% interval, conservative",
	);
	await expect(group(page, "Difference intervals").nth(3)).toHaveText(
		coverage(u.difference),
	);
	const chart = page.getByRole("img", {
		name: /accuracy by job, with intervals/,
	});
	await expect(
		chart.locator("text").filter({ hasText: /95% intervals/ }),
	).toHaveText([
		"higher is better · 95% intervals",
		"higher is better · 95% intervals, conservative",
	]);
	await expect(group(page, "Analysis unit").nth(1)).toHaveText("Requested");
	await expect(group(page, "Analysis unit").nth(2)).toHaveText(
		"imported group label",
	);
	// The page adds no wording of its own about what conservative means.
	await expect(page.getByText(/needs to be/)).toHaveCount(0);
});

test("score intervals withheld and difference intervals approximate: no level is claimed, nothing null is printed or drawn", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 34);
	const r = await result(page, 34);
	const u = r.uncertainty;
	expect([u.estimate.status, u.difference.status]).toEqual([
		"withheld",
		"approximate",
	]);
	await warningsShown(page, r);
	const table = scores(page, "RMSE");
	await expect(table.getByRole("columnheader")).toHaveText([
		"Job",
		"Head",
		"RMSE",
		"Interval",
		"n",
	]);
	for (const c of r.candidates) {
		expect(c.primary.interval).toBeNull();
		await expect(row(table, c.job_id).nth(3)).toHaveText("not reported");
	}
	const paired = differences(page, 24);
	await expect(paired.getByRole("columnheader").nth(2)).toHaveText(
		"Approximate interval",
	);
	const p = r.candidates[1].primary;
	await expect(row(paired, 25).nth(2)).toHaveText(
		span(p.difference_interval ?? [], diff),
	);
	await expect(page.getByText(/95% interval/)).toHaveCount(0);
	await noLevelClaimed(page, "RMSE", 24);
	// One whisker: the difference of #25. The scores show their points alone.
	await expect(whiskers(page)).toHaveCount(3);
	const chart = page.getByRole("img", { name: /RMSE by job, with intervals/ });
	await expect(
		chart.locator("text").filter({ hasText: /intervals/ }),
	).toHaveText([
		"lower is better · intervals not reported",
		"lower is better · approximate intervals",
	]);
	await expect(chart.locator("desc")).toContainText(
		"Scores: intervals not reported. Differences: approximate intervals.",
	);
	await expect(group(page, "Score intervals").nth(1)).toHaveText(
		"Not reported · low simulated coverage",
	);
	await expect(group(page, "Score intervals").nth(2)).toHaveText(
		coverage(u.estimate),
	);
	await expect(group(page, "Difference intervals").nth(2)).toHaveText(
		"Approximate, no level claimed",
	);
	await expect(group(page, "Difference intervals").nth(3)).toHaveText(
		coverage(u.difference),
	);
	// The regression metrics are all shown, recomputed by the comparison.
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
	for (const c of r.candidates)
		for (const [k, key] of ["mae", "rmse", "r2", "spearman"].entries())
			await expect(row(metrics, c.job_id).nth(3 + k)).toHaveText(
				c.metrics[key] == null ? "—" : num(Number(c.metrics[key])),
			);
});

test("a unit holding most of the records withholds every interval and keeps the test", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 36);
	const r = await result(page, 36);
	const u = r.uncertainty;
	await warningsShown(page, r);
	await expect(
		page.getByText(
			/^One unit holds 7 of the 12 held-out records \(58\.3%\), so the comparison rests mostly on that unit/,
		),
	).toBeVisible();
	await expect(
		scores(page, "RMSE").getByRole("columnheader").nth(3),
	).toHaveText("Interval");
	const paired = differences(page, 27);
	await expect(paired.getByRole("columnheader").nth(2)).toHaveText("Interval");
	await expect(row(paired, 28).nth(2)).toHaveText("not reported");
	await expect(row(paired, 28).nth(3)).toHaveText(
		`${pv(r.candidates[1].primary.p_value ?? NaN)}exact`,
	);
	// No interval at all: no whisker, and the legend does not offer one.
	await expect(whiskers(page)).toHaveCount(0);
	await noLevelClaimed(page, "RMSE", 27);
	await expect(page.locator("figcaption")).not.toContainText("Interval");
	await expect(group(page, "Analysis unit")).toHaveText([
		"group",
		"Followed the split",
		"aligned identity over the shorter sequence ≥ 0.8",
		"6",
		String(Math.floor(u.effective_units * 10) / 10),
		"12",
		"58.3% of records",
	]);
	for (const name of ["Score intervals", "Difference intervals"]) {
		const values = group(page, name);
		await expect(values.filter({ hasText: /^Not reported/ })).toHaveText(
			"Not reported · dominant unit",
		);
		await expect(values.last()).toHaveText("—");
	}
});

test("too few effective units, a record request on a grouped split and the fallback say why, in the result's words", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 35);
	let r = await result(page, 35);
	await warningsShown(page, r);
	await expect(page.getByLabel("Unit of analysis")).toHaveValue("group");
	await expect(group(page, "Analysis unit").nth(1)).toHaveText("Requested");
	await expect(group(page, "Analysis unit").nth(2)).toHaveText(
		"imported group label",
	);
	await expect(group(page, "Analysis unit").nth(4)).toHaveText("3");
	await expect(group(page, "Score intervals").nth(1)).toHaveText(
		"Not reported · few effective units",
	);
	await noLevelClaimed(page, "RMSE", 24);

	await openJob(page, 37);
	r = await result(page, 37);
	await warningsShown(page, r);
	await expect(page.getByLabel("Unit of analysis")).toHaveValue("record");
	await expect(
		page.getByText(
			/^The held-out records are analysed as independent units, as requested, although the split kept them in 6 groups/,
		),
	).toBeVisible();
	await expect(group(page, "Analysis unit").first()).toHaveText("record");
	await expect(group(page, "Analysis unit").nth(1)).toHaveText("Requested");

	await openJob(page, 38);
	r = await result(page, 38);
	await warningsShown(page, r);
	await expect(page.getByLabel("Unit of analysis")).toHaveValue("split");
	await expect(
		page.getByText(
			/^Jobs 29 and 30 used a similarity split saved without the unit of each record/,
		),
	).toBeVisible();
	await expect(group(page, "Analysis unit").nth(1)).toHaveText(
		"Fallback: the split recorded no units",
	);
	await noLevelClaimed(page, "RMSE", 29);
	// 36 units differ by real-valued amounts, more than the 30 the test enumerates: its p-value is estimated from
	// random sign patterns, and the smallest it can give is 1 / 10,001.
	const p = r.candidates[1].primary;
	expect([p.p_value_exact, p.differing_units]).toEqual([false, 36]);
	const cells = row(differences(page, 29), 30);
	await expect(cells.nth(3)).toHaveText(`${pv(p.p_value ?? NaN)}estimated`);
	await expect(cells.nth(3).getByTitle(String(p.p_value))).toBeVisible();
	await expect(cells.nth(4)).toHaveText(pv(1 / 10_001));
	await expect(cells.nth(5)).toHaveText("36");
	await expect(group(page, "Paired test").nth(4)).toHaveText("42");
});

test("reopening a comparison whose request named no unit or seed takes them from its result", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 40)).toContainText("succeeded");
	// #31 as if requested from Studio 0.5 without bootstrap_unit or bootstrap_seed, which ran with that version's
	// defaults and recorded them; #37 as if its request had not named the records it asked for.
	await page.evaluate(() => {
		const store = JSON.parse(localStorage.getItem("test-store") ?? "{}");
		const older = store.jobs.find((j: { id: number }) => j.id === 31);
		delete older.parameters.bootstrap_unit;
		delete older.parameters.bootstrap_seed;
		older.result.bootstrap.unit = "record";
		older.result.bootstrap.seed = 9;
		const current = store.jobs.find((j: { id: number }) => j.id === 37);
		delete current.parameters.unit;
		delete current.parameters.seed;
		localStorage.setItem("test-store", JSON.stringify(store));
	});
	await page.reload();
	await openJob(page, 31);
	await expect(page.getByLabel("Unit of analysis")).toHaveValue("record");
	await expect(page.getByLabel("Seed", { exact: true })).toHaveValue("9");
	await openJob(page, 37);
	await expect(page.getByLabel("Unit of analysis")).toHaveValue("record");
	await expect(page.getByLabel("Seed", { exact: true })).toHaveValue("42");
	// A result that followed the split reopens on the split.
	await openJob(page, 36);
	await expect(page.getByLabel("Unit of analysis")).toHaveValue("split");
});

test("a result stored before the uncertainty block is shown with its bootstrap block, as it was stored", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 31);
	const r = await result(page, 31);
	expect(r.uncertainty).toBeUndefined();
	await warningsShown(page, r);
	await expect(page.getByText("Recorded by an earlier version")).toBeVisible();
	// The setup reads the names that version used: bootstrap_unit was an explicit choice of unit.
	await expect(page.getByLabel("Unit of analysis")).toHaveValue("group");
	await expect(page.getByLabel("Seed", { exact: true })).toHaveValue("42");
	const table = scores(page, "accuracy");
	await expect(table.getByRole("columnheader")).toHaveText([
		"Job",
		"Head",
		"accuracy",
		"95% interval",
		"Difference",
		"95% interval",
		"n",
	]);
	for (const c of r.candidates) {
		const cells = row(table, c.job_id);
		const reference = c.job_id === 21;
		await expect(cells.nth(3)).toHaveText(span(c.primary.interval ?? []));
		await expect(cells.nth(4)).toHaveText(
			reference ? "reference" : diff(c.primary.difference),
		);
		await expect(cells.nth(5)).toHaveText(
			reference ? "" : span(c.primary.difference_interval ?? [], diff),
		);
	}
	await expect(
		page.getByLabel("Interval method").getByRole("definition"),
	).toHaveText([
		"paired percentile bootstrap",
		"95%",
		"group",
		"6",
		"1,000",
		"42",
		"candidate minus reference",
	]);
	await expect(
		page.getByRole("table", { name: /^Differences from/ }),
	).toHaveCount(0);
	await expect(page.getByText("p (sign-flip)")).toHaveCount(0);
	await expect(page.getByText("95% paired percentile bootstrap")).toBeVisible();
});

/**
 * Rewrites a stored comparison result, as another runtime would have stored it, and reloads the page. Each change
 * sets the field at a dotted path ("uncertainty.estimate.level", "candidates.2.primary.interval"); `drop` removes them.
 */
async function restate(
	page: Page,
	id: number,
	changes: [path: string, value: unknown][],
	drop: string[] = [],
) {
	await page.evaluate(
		([id, changes, drop]) => {
			type Node = Record<string, unknown>;
			const store = JSON.parse(localStorage.getItem("test-store") ?? "{}");
			const job = store.jobs.find((j: { id: number }) => j.id === id);
			const parent = (path: string) => {
				const keys = path.split(".");
				const last = keys.pop() as string;
				const node = keys.reduce((o: Node, k) => o[k] as Node, job.result);
				return [node, last] as const;
			};
			for (const [path, value] of changes) {
				const [node, key] = parent(path);
				node[key] = value;
			}
			for (const path of drop) {
				const [node, key] = parent(path);
				delete node[key];
			}
			localStorage.setItem("test-store", JSON.stringify(store));
		},
		[id, changes, drop] as const,
	);
	await page.reload();
	await expect(status(page, id)).toContainText("succeeded");
}

test("levels, headers and methods come from the result, never from the page", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 40)).toContainText("succeeded");
	await restate(page, 40, [
		["uncertainty.estimate.level", 0.9],
		["uncertainty.estimate.conservative", true],
		["uncertainty.estimate.method", "fixture method"],
		["uncertainty.difference.status", "approximate"],
		["uncertainty.difference.level", null],
		// One head's interval withheld with the reason the runtime gives for it.
		["candidates.1.primary.interval", null],
		["candidates.1.primary.interval_withheld_because", "no squared error"],
		// A head's interval left out without a reason: not reported either.
		["candidates.2.primary.interval", null],
		// The runtime's list as given: a sentence it repeats is shown twice.
		["warnings", ["First caveat.", "First caveat.", "Second caveat."]],
	]);
	await expect(scores(page, "accuracy").getByRole("columnheader")).toHaveText([
		"Job",
		"Head",
		"accuracy",
		"90% interval, conservative",
		"n",
	]);
	await expect(row(scores(page, "accuracy"), 22).nth(3)).toHaveText(
		"not reported",
	);
	await expect(row(scores(page, "accuracy"), 23).nth(3)).toHaveText(
		"not reported",
	);
	await expect(
		differences(page, 21).getByRole("columnheader").nth(2),
	).toHaveText("Approximate interval");
	await expect(page.getByText(/95% interval/)).toHaveCount(0);
	await expect(group(page, "Score intervals").first()).toHaveText(
		"fixture method",
	);
	await expect(group(page, "Score intervals").nth(1)).toHaveText(
		"90% interval, conservative",
	);
	await expect(page.getByText("First caveat.", { exact: true })).toHaveCount(2);
	await expect(page.getByText("Second caveat.", { exact: true })).toBeVisible();
	// One score and two differences keep their intervals; the two null ones are not drawn.
	await expect(whiskers(page)).toHaveCount(9);
});

test("no warnings shows no caveat, and a result from an older runtime points to report.md", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 40)).toContainText("succeeded");
	await restate(page, 40, [["warnings", []]]);
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(0);
	await expect(page.getByText("Caveats are in the report")).toHaveCount(0);
	await restate(page, 40, [], ["warnings"]);
	await expect(page.getByText("Warning", { exact: true })).toHaveCount(0);
	await expect(page.getByText("Caveats are in the report")).toBeVisible();
	await expect(page.getByText(/predates caveat reporting/)).toContainText(
		"report.md",
	);
});

test("says which way is better, in Train's words, without reading a sign the result does not define", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 40)).toContainText("succeeded");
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
		chart.locator("text").filter({ hasText: /^higher is better/ }),
	).toHaveCount(2);

	await openJob(page, 34);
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
		chart.locator("text").filter({ hasText: /^lower is better/ }),
	).toHaveCount(2);
	await expect(chart.locator("desc")).toContainText(
		"For RMSE, lower is better.",
	);

	// Another definition of the difference: the direction stays, the sign is not read for it. (A reload shows the
	// latest comparison, #40.)
	await restate(page, 40, [["uncertainty.difference.definition", "other"]]);
	await expect(
		page.getByText(/Higher is better for accuracy\.$/),
	).toBeVisible();
	await expect(page.getByText(/positive difference/)).toHaveCount(0);
	// No metric named: nothing is claimed about the primary metric.
	await restate(page, 40, [], ["primary_metric"]);
	await expect(tile).toHaveText("Primary metricprimary metric");
	await expect(
		chart.locator("text").filter({ hasText: /is better/ }),
	).toHaveCount(0);
});

test("a comparison the runtime refuses fails with its message", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 36);
	// The aptamer dataset has no group labels.
	await page.getByLabel("Unit of analysis").selectOption("group");
	await page.getByRole("button", { name: "Compare heads" }).click();
	await expect(status(page, 41)).toContainText("failed");
	await expect(status(page, 41).getByRole("alert")).toHaveText(
		"Group analysis requires a group label for every held-out record",
	);
	expect(
		(await calls(page, "scientific_request", "submit")).map((c) => c.args.body),
	).toEqual([
		{
			project_id: 4,
			operation: "bench.compare",
			device: "cpu",
			parameters: {
				job_ids: [27, 28],
				name: "Aptamer heads",
				unit: "group",
				seed: 42,
			},
		},
	]);
});

test("running, failed and cancelled comparisons show their state", async ({
	page,
}) => {
	await open(page);
	await openJob(page, 32);
	await expect(status(page, 32)).toContainText("failed");
	await expect(status(page, 32).getByRole("alert")).toHaveText(NOT_COMPARABLE);
	await expect(page.getByRole("table")).toHaveCount(0);
	// The failed job's heads are selected again, so the setup says why.
	await expect(
		page.getByRole("status").filter({ hasText: NOT_COMPARABLE }),
	).toContainText("Job #26 differs from reference job #21 in held-out IDs.");

	await openJob(page, 33);
	await expect(status(page, 33)).toContainText("running");
	await expect(status(page, 33)).toContainText(
		"Pairing held-out IDs and targets",
	);
	await expect(page.getByText("Comparing heads")).toBeVisible();
	await page.getByRole("button", { name: "Cancel job" }).click();
	await page.getByRole("button", { name: "Stop job" }).click();
	await expect(status(page, 33)).toContainText("cancelled");
	await expect(page.getByText("Comparing heads")).toHaveCount(0);
});

test("exports the four report files of the shown comparison by their artifact IDs", async ({
	page,
}) => {
	await open(page);
	await expect(status(page, 40)).toContainText("succeeded");
	const r = await result(page, 40);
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
	await expect(status(page, 40)).toContainText("succeeded");
	// As if #31's reference were no longer a finished training job of this project.
	await page.evaluate(() => {
		const store = JSON.parse(localStorage.getItem("test-store") ?? "{}");
		const job = store.jobs.find((j: { id: number }) => j.id === 31);
		job.parameters.job_ids = [99, 21, 22];
		localStorage.setItem("test-store", JSON.stringify(store));
	});
	await page.reload();
	await openJob(page, 31);
	const notice = page
		.getByRole("status")
		.filter({ hasText: "Not every head of job #31 is available" });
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
			"Compares 2 heads against job #21. Not the same heads as job #31.",
		),
	).toBeVisible();
	await page.getByRole("button", { name: "Compare heads" }).click();
	await expect(status(page, 41)).toBeVisible();
	const submits = await calls(page, "scientific_request", "submit");
	// #31 asked for groups under the old name; the new request says so with the new one.
	expect(submits.map((c) => c.args.body)).toEqual([
		{
			project_id: 4,
			operation: "bench.compare",
			device: "cpu",
			parameters: { job_ids: [21, 22], unit: "group", seed: 42 },
		},
	]);
	// The new comparison has all its heads: no notice.
	await expect(notice).toHaveCount(0);
});
