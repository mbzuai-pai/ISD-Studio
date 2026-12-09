import { expect, type Page, test } from "@playwright/test";

// Part of `npm run shots` (the shots config matches every shots.spec.ts under scripts/). The fixture answers
// RNA classification only, so this walk wraps its native bridge to return the other prediction workflows, trained
// heads (class and regression), the model resources and the head catalog, and the Single sequence setup, running and
// failed states. Captures go to shots/<viewport>/ next to the main walk's.

/** Wraps the fixture's __TAURI_INTERNALS__.invoke as soon as main.tsx installs it. Self-contained: Playwright
 * serialises it into the page. */
function extendFixture() {
	// biome-ignore lint/suspicious/noExplicitAny: the bridge's payloads are untyped JSON, shaped by the fixture.
	type Any = Record<string, any>;
	function random(seed: number) {
		let a = seed >>> 0;
		return () => {
			a = (a + 0x6d2b79f5) >>> 0;
			let t = a;
			t = Math.imul(t ^ (t >>> 15), t | 1);
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}
	function hash(text: string) {
		let h = 2166136261;
		for (let i = 0; i < text.length; i++)
			h = Math.imul(h ^ text.charCodeAt(i), 16777619);
		return h >>> 0;
	}
	const round = (n: number) => Number(n.toFixed(4));
	const workflows = [
		{
			id: "rna_classification",
			task: "function/ncrna_class",
			head_path: "10M-Alpha/function/ncrna_class/seed-44",
			ready: true,
			seed: 44,
			depth: 12,
			available_seeds: [42, 43, 44],
			min_length: 1,
			max_length: 1022,
			setup_command: null,
		},
		{
			id: "secondary_structure",
			task: "structure/bprna_pairs",
			head_path: "10M-Alpha/structure/bprna_pairs/seed-44",
			ready: true,
			seed: 44,
			depth: 12,
			available_seeds: [44],
			min_length: 1,
			max_length: 512,
			setup_command: null,
		},
		{
			id: "mutation_effect",
			task: null,
			head_path: null,
			ready: true,
			seed: null,
			depth: 12,
			available_seeds: [],
			min_length: 1,
			max_length: 1022,
			setup_command: null,
		},
		{
			id: "rna_protein_binding",
			task: "interaction/PUM2_K562",
			head_path: "10M-Alpha/interaction/PUM2_K562/seed-44",
			ready: true,
			seed: 44,
			depth: 12,
			available_seeds: [44],
			min_length: 100,
			max_length: 100,
			setup_command: null,
		},
		{
			id: "molecular_interface",
			task: "interaction/binding_interface",
			head_path: "10M-Alpha/interaction/binding_interface/seed-44",
			ready: true,
			seed: 44,
			depth: 12,
			available_seeds: [44],
			min_length: 1,
			max_length: 1022,
			setup_command: null,
		},
	];
	const groups: [string, string[]][] = [
		["function", ["ncrna_class", "rfam_family", "go_molecular", "go_process"]],
		["structure", ["bprna_pairs", "pseudoknots", "loop_type", "accessibility"]],
		[
			"interaction",
			["PUM2_K562", "QKI_HepG2", "binding_interface", "IGF2BP1_K562"],
		],
		["localization", ["nuclear_fraction", "exosome", "cytosol"]],
		["modification", ["m6a_site", "pseudouridine", "editing_site"]],
	];
	const heads: Any[] = [];
	for (let k = 0; heads.length < 1300; k++)
		for (const [group, names] of groups)
			for (const name of names)
				for (const seed of [42, 43, 44, 45, 46]) {
					if (heads.length >= 1300) break;
					const task = `${group}/${name}${k ? `_v${k + 1}` : ""}`;
					const path = `10M-Alpha/${task}/seed-${seed}`;
					const ready = hash(path) % 4 !== 0;
					heads.push({
						model: "10M-Alpha",
						task,
						path,
						seed,
						ready,
						revision: "b91e04d",
						setup_command: ready
							? ""
							: `uv run isd-runtime --heads install ${path}`,
						// As the runtime lists 10M-Alpha: float32 for the interface heads, none otherwise (or not set up).
						declared_precision:
							ready && name === "binding_interface" ? "float32" : null,
					});
				}

	function structure(sequence: string) {
		const n = sequence.length;
		const rand = random(hash(sequence));
		const matrix = Array.from({ length: n }, () =>
			Array.from({ length: n }, () => round(rand() * 0.04)),
		);
		const stems = [
			[1, n - 3, 7],
			[10, 26, 4],
			[n - 30, n - 14, 5],
		];
		for (const [a, b, len] of stems)
			for (let k = 0; k < len; k++) {
				const i = a + k;
				const j = b - k;
				if (i < 1 || j > n || i >= j) continue;
				const p = round(0.55 + rand() * 0.43);
				matrix[i - 1][j - 1] = p;
				matrix[j - 1][i - 1] = p;
			}
		const pairs: number[][] = [];
		for (let i = 0; i < n; i++)
			for (let j = i + 1; j < n; j++)
				if (matrix[i][j] > 0.5) pairs.push([i + 1, j + 1]);
		return {
			pair_probabilities: matrix,
			threshold: 0.5,
			candidate_pairs: pairs,
		};
	}
	function interfaceOutput(sequence: string) {
		const labels = ["protein", "RNA", "small molecule"];
		const rand = random(hash(sequence) + 7);
		const centres = labels.map(() => Math.floor(rand() * sequence.length));
		return {
			labels,
			probabilities: Array.from({ length: sequence.length }, (_, i) =>
				labels.map((_, l) =>
					round(
						Math.min(
							0.99,
							(l === 2 ? 0.55 : 0.92) *
								Math.exp(-((i - centres[l]) ** 2) / 30) +
								rand() * 0.05,
						),
					),
				),
			),
		};
	}
	function transform(job: Any) {
		if (job.status !== "succeeded" || !job.result) return job;
		const p = job.parameters ?? {};
		if (job.operation === "models.apply_probe" && p.artifact_id === 18)
			return {
				...job,
				result: {
					...job.result,
					task: "regression",
					predictions: p.records.map((r: Any) => ({
						id: r.id,
						prediction: round(
							-28 - random(hash(r.sequence))() * 24 - r.sequence.length / 9,
						),
					})),
				},
			};
		if (job.operation !== "models.predict") return job;
		const workflow = String(p.workflow);
		if (workflow === "rna_classification") return job;
		const w = workflows.find((x) => x.id === workflow);
		const records = (p.records as Any[]).map((r) => {
			let output: Any;
			if (workflow === "secondary_structure") output = structure(r.sequence);
			else if (workflow === "molecular_interface")
				output = interfaceOutput(r.sequence);
			else if (workflow === "mutation_effect") {
				const rand = random(hash(r.sequence) + 3);
				output = {
					variants: (r.variants as Any[]).map((v) => ({
						...v,
						log_odds: round(-3.2 + rand() * 4),
					})),
				};
			} else {
				const bound = round(0.08 + random(hash(r.sequence) + 11)() * 0.9);
				output = {
					scores: [
						{ label: "PUM2 bound", probability: bound },
						{ label: "unbound", probability: round(1 - bound) },
					].sort((a, b) => b.probability - a.probability),
				};
			}
			return { id: r.id, sequence: r.sequence, output };
		});
		return {
			...job,
			result: {
				...job.result,
				workflow,
				head: w?.head_path ?? "masked language model",
				depth: w?.depth,
				records,
			},
		};
	}

	async function handle(
		// biome-ignore lint/suspicious/noExplicitAny: the bridge's payloads are untyped JSON, shaped by the fixture.
		original: (command: string, args?: Any) => Promise<any>,
		command: string,
		args: Any = {},
	) {
		if (command === "riboloop_status") {
			const status = await original(command, args);
			return sessionStorage.getItem("shots-provider") === "missing"
				? {
						...status,
						ready: false,
						model: "riboloop/RiboLoop-Alpha-10M",
						setup_command:
							"uv tool run --from isd-studio isd-runtime --install-riboloop --revision 7f3c2a1",
					}
				: status;
		}
		if (command === "predict_sequence") {
			const mode = sessionStorage.getItem("shots-predict");
			if (mode === "slow") await new Promise((r) => setTimeout(r, 4000));
			if (mode === "fail")
				throw "RiboLoop stopped: the model files in the cache are incomplete. Run the setup command again to repair them.";
			return original(command, args);
		}
		if (command !== "scientific_request") return original(command, args);
		const action = args.action;
		if (action === "workflows") {
			if (sessionStorage.getItem("shots-workflows") === "fail")
				throw "The local runtime did not answer (workflows).";
			return { workflows };
		}
		if (action === "heads") {
			const q = String(args.query?.task ?? "").toLowerCase();
			const found = heads.filter((h) => !q || h.task.toLowerCase().includes(q));
			const offset = Number(args.query?.offset ?? 0);
			return {
				total: found.length,
				heads: found.slice(offset, offset + Number(args.query?.limit ?? 10)),
			};
		}
		if (action === "probe")
			return {
				weights: [1, 2],
				task: args.artifactId === 18 ? "regression" : "classification",
				model: "10M-Alpha",
			};
		const value = await original(command, args);
		if (action === "models")
			return {
				models: [
					{
						...value.models[0],
						download_command:
							"uv run isd-runtime --models download riboloop/RiboLoop-Alpha-10M --revision 7f3c2a1",
						update_command:
							"uv run isd-runtime --models update riboloop/RiboLoop-Alpha-10M",
						remove_command:
							"uv run isd-runtime --models remove riboloop/RiboLoop-Alpha-10M --revision 7f3c2a1",
						cached_revisions: ["7f3c2a1", "5e21c90"],
					},
					{
						id: "100M-Beta",
						ready: false,
						source: "riboloop/RiboLoop-Beta-100M",
						revision: "c40d8e2",
						license: "CC-BY-NC-4.0",
						max_length: 1022,
						width: 1024,
						capabilities: ["predict", "embed"],
						download_command:
							"uv run isd-runtime --models download riboloop/RiboLoop-Beta-100M --revision c40d8e2",
						cached_revisions: [],
					},
				],
				catalog: {
					ready: true,
					count: 1300,
					expected_count: 1300,
					source: "riboloop/RiboLoop-Heads",
					revision: "b91e04d",
					license: "CC-BY-NC-4.0",
					setup_command: "uv run isd-runtime --heads install-catalog",
				},
			};
		if (action === "project" && value?.id === 1)
			return {
				...value,
				experiments: [
					{
						id: 9,
						name: "Probe training",
						dataset_id: 1,
						artifacts: [
							{
								id: 17,
								name: "Linear probe",
								kind: "probe",
								path: "heads/probe-17.json",
							},
							{
								id: 18,
								name: "Stability regressor (ΔG)",
								kind: "probe",
								path: "heads/probe-18.json",
							},
						],
					},
				],
			};
		if (action === "job") return transform(value);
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

async function shot(page: Page, name: string, fullPage = true) {
	await page.evaluate(() => document.fonts.ready);
	await page.waitForTimeout(250);
	await page.screenshot({
		path: `shots/${test.info().project.name}/${name}.png`,
		fullPage,
		animations: "disabled",
	});
}

const results = (page: Page) =>
	page.getByRole("table", { name: "Prediction results" });

/** Runs a prediction and waits for this run's results (not the previous job's). */
async function run(page: Page) {
	await page.getByRole("button", { name: "Run prediction" }).click();
	await expect(page.getByText(/Job #\d+ · (queued|running)/)).toBeVisible();
	await expect(page.getByText(/Job #\d+ · succeeded/)).toBeVisible({
		timeout: 15_000,
	});
	await expect(results(page)).toBeVisible();
}

test("capture the Predict and Single sequence states", async ({ page }) => {
	test.setTimeout(240_000);
	await page.addInitScript(extendFixture);
	await page.goto("/?fixture=reset#predict");
	const workflow = page.getByLabel("Workflow / head");
	await expect(workflow).toHaveValue("rna_classification");

	// Disabled, and saying why: a model that is not downloaded, a workflow whose length excludes the dataset.
	await page.getByLabel("Foundation model").selectOption("100M-Beta");
	await expect(page.getByText(/Download 100M-Beta to run/)).toBeVisible();
	await shot(page, "20-predict-model-missing");
	await page.getByLabel("Foundation model").selectOption("10M-Alpha");
	await workflow.selectOption("rna_protein_binding");
	await expect(
		page.getByRole("button", { name: "Run prediction" }),
	).toBeDisabled();
	await shot(page, "21-predict-incompatible");

	// Running, then a secondary-structure result.
	await workflow.selectOption("secondary_structure");
	await page.getByRole("button", { name: "Run prediction" }).click();
	await expect(page.getByText(/Job #\d+ · running/)).toBeVisible();
	await shot(page, "22-predict-running");
	await expect(page.getByText(/Job #\d+ · succeeded/)).toBeVisible({
		timeout: 15_000,
	});
	await results(page).getByRole("row").nth(1).click();
	await shot(page, "23-predict-structure");

	await workflow.selectOption("molecular_interface");
	await run(page);
	await results(page).getByRole("row").nth(2).click();
	await shot(page, "24-predict-interface");

	// Mutation effect needs a variant per record; build them from the stored records.
	await workflow.selectOption("mutation_effect");
	const variants = await page.evaluate(() => {
		const store = JSON.parse(localStorage.getItem("isd-fixture-demo") ?? "{}");
		const alt: Record<string, string> = { A: "G", G: "A", C: "U", U: "C" };
		return (store.records["1"] as { id: string; sequence: string }[])
			.flatMap((r) =>
				[12, 31, 47].map((p) => {
					const ref = r.sequence[p - 1];
					return `${r.id},${p},${ref},${alt[ref]}`;
				}),
			)
			.join("\n");
	});
	await page
		.getByLabel("Observed variants (record ID, position, ref, alt)")
		.fill(variants);
	await shot(page, "25-predict-mutation-setup");
	await run(page);
	await shot(page, "26-predict-mutation");

	// Heads trained in this project: a classifier and a regressor.
	await workflow.selectOption("probe:17");
	await expect(page.getByText(/Trained head: Linear probe/)).toBeVisible();
	await run(page);
	await results(page).getByRole("row").nth(4).click();
	await shot(page, "27-predict-probe-class");
	await workflow.selectOption("probe:18");
	await run(page);
	await shot(page, "28-predict-probe-regression");

	// Export with its confirmation, then the model resources and head catalog.
	await page.getByLabel("Selected record only").check();
	await page.getByRole("button", { name: "Export results" }).click();
	await expect(page.getByText(/Saved to Downloads/)).toBeVisible();
	await shot(page, "29-predict-export", false);
	await page
		.getByRole("button", { name: /Model resources and head catalog/ })
		.click();
	await page.getByLabel("Catalog task filter").fill("interaction");
	await page.getByRole("button", { name: "Search head catalog" }).click();
	await page
		.getByRole("table", { name: "Released heads" })
		.getByRole("row")
		.nth(2)
		.click();
	await page.getByRole("button", { name: "Next heads" }).click();
	await page
		.getByRole("table", { name: "Released heads" })
		.getByRole("row")
		.nth(4)
		.click();
	await page.getByText(/Path · seed/).scrollIntoViewIfNeeded();
	await shot(page, "30-predict-resources");

	// A released binding head on a dataset of 100 nt records.
	await page.goto("/?fixture#projects");
	await page.getByLabel("Dataset file").setInputFiles({
		name: "pum2-eclip-100nt.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(
			[
				"id,sequence",
				...Array.from({ length: 14 }, (_, i) => {
					let s = "";
					let x = 7 + i * 13;
					for (let k = 0; k < 100; k++) {
						x = (x * 1103515245 + 12345) % 2147483648;
						s += "ACGU"[(x >>> 16) % 4];
					}
					return `pum2-${String(i + 1).padStart(3, "0")},${s}`;
				}),
			].join("\n"),
		),
	});
	await page
		.getByRole("button", { name: "Import dataset", exact: true })
		.click();
	await page.getByRole("button", { name: "Predict", exact: true }).click();
	await page.getByLabel("Workflow / head").selectOption("rna_protein_binding");
	await run(page);
	await results(page).getByRole("row").nth(3).click();
	await shot(page, "31-predict-binding");

	// Single sequence: setup required, invalid input, running, failed.
	await page.evaluate(() =>
		sessionStorage.setItem("shots-provider", "missing"),
	);
	await page
		.getByRole("button", { name: "Single sequence", exact: true })
		.click();
	await expect(page.getByText("Setup required")).toBeVisible();
	await shot(page, "32-single-setup");
	await page.evaluate(() => sessionStorage.removeItem("shots-provider"));
	await page.getByRole("button", { name: "Check again" }).click();
	await expect(page.getByRole("button", { name: "Run locally" })).toBeVisible();
	await page
		.getByRole("textbox", { name: "RNA sequence" })
		.fill(">tRNA-Phe\nGCGGAUUUAGCUCAGTTGGGAGAGC");
	await shot(page, "33-single-invalid");
	await page.getByRole("button", { name: "Load example" }).click();
	await page.evaluate(() => sessionStorage.setItem("shots-predict", "slow"));
	await page.getByRole("button", { name: "Run locally" }).click();
	await expect(page.getByText("Running RiboLoop locally…")).toBeVisible();
	await shot(page, "34-single-running");
	await expect(
		page.getByRole("table", { name: "Ranked probabilities" }),
	).toBeVisible({ timeout: 10_000 });
	await page.evaluate(() => sessionStorage.setItem("shots-predict", "fail"));
	await page.getByRole("button", { name: "Run locally" }).click();
	await expect(page.getByText("Run failed")).toBeVisible();
	await shot(page, "35-single-failed");
	await page.evaluate(() => sessionStorage.removeItem("shots-predict"));
	await page.getByRole("button", { name: "Run again" }).click();
	await page.getByRole("button", { name: "Provenance" }).click();
	await page.getByRole("button", { name: "Export JSON" }).click();
	await expect(page.getByText(/Saved to/)).toBeVisible();
	await shot(page, "36-single-export");

	// Predict when the workflows request fails: the error, and a run note that says so rather than "Loading".
	await page.evaluate(() => sessionStorage.setItem("shots-workflows", "fail"));
	await page.getByRole("button", { name: "Predict", exact: true }).click();
	await expect(
		page
			.getByRole("alert")
			.filter({ hasText: "Workflows could not be loaded" }),
	).toBeVisible();
	await page.evaluate(() => window.scrollTo(0, 0));
	await shot(page, "37-predict-workflows-failed");
});

/** Single sequence from a runtime that reports the backbone precision. Self-contained: Playwright serialises it. */
function reportPrecision() {
	// biome-ignore lint/suspicious/noExplicitAny: the bridge's payloads are untyped JSON, shaped by the fixture.
	type Any = Record<string, any>;
	let internals: Any;
	Object.defineProperty(window, "__TAURI_INTERNALS__", {
		configurable: true,
		get: () => internals,
		set(value: Any) {
			const original = value.invoke.bind(value);
			internals = {
				...value,
				invoke: async (command: string, args?: Any) => {
					const result = await original(command, args);
					return command === "predict_sequence"
						? { ...result, precision: "float32" }
						: result;
				},
			};
		},
	});
}

// The fixture's own workflows (no extendFixture): 160M-Beta's heads declare bfloat16, and cuda:1 is a GPU without it.
test("capture backbone precision on Predict and Single sequence", async ({
	page,
}) => {
	test.setTimeout(180_000);
	await page.addInitScript(reportPrecision);
	await page.goto("/?fixture=reset#predict");
	const model = page.getByLabel("Foundation model");
	const device = page.getByLabel("Device", { exact: true });
	const precision = page.getByLabel("Precision", { exact: true });
	const provenance = page.getByRole("button", { name: "Provenance" });
	// Full-page captures start at the top: a page left scrolled would show the sticky header mid-page.
	const capture = async (name: string) => {
		await page.evaluate(() => window.scrollTo(0, 0));
		await shot(page, name);
	};

	// The choice, offered for a head whose card declares bfloat16; the default on CPU is float32, with a warning.
	await model.selectOption("160M-Beta");
	await device.selectOption("cpu");
	await expect(precision).toBeVisible();
	await capture("50-predict-precision-setup");
	// The head catalog with each card's precision.
	await page
		.getByRole("button", { name: /Model resources and head catalog/ })
		.click();
	await page.getByRole("button", { name: "Search head catalog" }).click();
	await expect(
		page.getByRole("columnheader", { name: "Card precision" }),
	).toBeVisible();
	await page
		.getByText(/heads$/)
		.last()
		.scrollIntoViewIfNeeded();
	await shot(page, "56-predict-precision-catalog", false);
	await page
		.getByRole("button", { name: /Model resources and head catalog/ })
		.click();
	await run(page);
	await provenance.click();
	await capture("51-predict-precision-cpu");

	// A GPU without bfloat16: float32 instead, with a warning; asking for bfloat16 there is refused.
	await device.selectOption("cuda:1");
	await run(page);
	await provenance.click();
	await capture("52-predict-precision-fallback");
	await precision.selectOption("bfloat16");
	await page.getByRole("button", { name: "Run prediction" }).click();
	// The refusal's own sentence (the fallback warning above also says the device cannot run bfloat16).
	await expect(
		page.getByText(/Request float32 or choose another device\.$/),
	).toBeVisible({ timeout: 15_000 });
	await capture("53-predict-precision-refused");

	// A runtime from before precision was reported: no choice, and unknown in provenance.
	await page.evaluate(() => sessionStorage.setItem("test-older-runtime", "1"));
	await model.selectOption("10M-Alpha");
	await model.selectOption("160M-Beta");
	await device.selectOption("cuda:0");
	await expect(precision).toHaveCount(0);
	await run(page);
	await provenance.click();
	await capture("54-predict-precision-older-runtime");
	await page.evaluate(() => sessionStorage.removeItem("test-older-runtime"));

	// Single sequence: the precision row when the result reports it.
	await page
		.getByRole("button", { name: "Single sequence", exact: true })
		.click();
	await page.getByRole("button", { name: "Load example" }).click();
	await page.getByRole("button", { name: "Run locally" }).click();
	await expect(
		page.getByRole("table", { name: "Ranked probabilities" }),
	).toBeVisible({ timeout: 10_000 });
	await provenance.click();
	await capture("55-single-precision");
});
