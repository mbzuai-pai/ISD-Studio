import { expect, type Page, test } from "@playwright/test";

async function desktop(page: Page) {
	await page.addInitScript(() => {
		type Rec = {
			id: string;
			sequence: string;
			target: string | null;
			split: string | null;
			group: null;
		};
		type Row = Record<string, unknown>;
		type Job = {
			id: number;
			operation: string;
			parameters: Row;
			project_id: number | null;
			device: string;
			progress: number;
			message: string;
			status: string;
			error: null;
			result: Row | null;
		};
		type Store = {
			projects: { id: number; name: string }[];
			datasets: {
				id: number;
				name: string;
				source: string;
				record_count: number;
			}[];
			rows: Rec[];
			jobs: Job[];
			artifacts: { id: number; name: string; kind: string; path: string }[];
		};
		const read = (): Store =>
			JSON.parse(
				localStorage.getItem("test-store") ??
					'{"projects":[],"datasets":[],"rows":[],"jobs":[],"artifacts":[]}',
			);
		const persist = (s: Store) =>
			localStorage.setItem("test-store", JSON.stringify(s));
		const split = {
			counts: { train: 4, validation: 2, test: 2 },
			strategy: "predefined",
			seed: 42,
			dataset_fingerprint: "fixture-dataset",
			protocol: "fixture protocol",
		};
		const sae = {
			id: "fixture-sae",
			model: "10M-Alpha",
			stage: "Final",
			revision: "fixture-sae-rev",
			license: "CC-BY-NC-4.0",
			source: "fixture source",
			ready: true,
			feature_count: 128,
			attention_calls: 2,
			attention_heads: 2,
			stages: [1, 2, 3],
			setup_command: "",
		};
		const initJobResult = (j: Job, s: Store): Row => {
			if (j.operation === "models.predict") {
				const records = j.parameters.records as {
					id: string;
					sequence: string;
				}[];
				return {
					model: "10M-Alpha",
					model_revision: "fixture-model",
					head: "seed-44/fixture",
					seed: 44,
					workflow: "rna_classification",
					records: records.map((r) => ({
						...r,
						output: {
							scores: [
								{ label: "class A", probability: 0.875 },
								{ label: "class B", probability: 0.125 },
							],
						},
					})),
				};
			}
			if (j.operation === "models.train_probe") {
				s.artifacts = [
					{
						id: 17,
						name: "Fixture probe",
						kind: "probe",
						path: "fixture-head.json",
					},
				];
				return {
					model: "10M-Alpha",
					task: "classification",
					architecture: "linear",
					classes: ["a", "b"],
					experiment_id: 3,
					artifact_id: 17,
					metrics: { accuracy: 1, macro_f1: 1 },
					predictions: [
						{ id: "r7", target: "a", prediction: "a" },
						{ id: "r8", target: "b", prediction: "b" },
					],
					split,
					history: [
						{ epoch: 1, train_loss: 0.8, validation_loss: 0.7 },
						{ epoch: 2, train_loss: 0.54, validation_loss: 0.6 },
					],
				};
			}
			if (j.operation === "models.apply_probe")
				return {
					model: "10M-Alpha",
					artifact_id: 17,
					predictions: (j.parameters.records as { id: string }[]).map((r) => ({
						id: r.id,
						prediction: "a",
					})),
				};
			if (j.operation === "atlas.inspect") {
				const stages = j.parameters.stages as number[];
				return {
					sae: sae.id,
					model: sae.model,
					feature: j.parameters.feature,
					sequence: "ACGU",
					positions: [1, 2, 3, 4],
					activations: [0, 0.125, 1.75, 0],
					attention: [
						[0.1, 0.2, 0.3, 0.4],
						[0.2, 0.1, 0.4, 0.3],
						[0.05, 0.45, 0.4, 0.1],
						[0.2, 0.2, 0.3, 0.3],
					],
					base_pairs: [[1, 4]],
					base_pair_source: "user-supplied dot-bracket",
					stage_metric: "hidden RMS",
					backbone_dtype: "bfloat16",
					attention_normalization: "per-query row normalization",
					stages: stages.map((stage) => ({
						stage,
						values: [0, stage + 0.125, stage + 0.25, stage + 0.5],
					})),
					attention_layer: j.parameters.attention_layer,
					attention_head: j.parameters.attention_head,
					evidence: sessionStorage.getItem("test-partial")
						? []
						: [
								{
									concept_id: "hairpin",
									concept: "Hairpin",
									metric: "test_auprc",
									value: 0.8125,
									source: "fixture-release",
									examples: [
										{
											id: "reference-42",
											title: "Fixture example",
											position: 3,
											split: "held-out",
											peak: 1.75,
										},
									],
								},
							],
				};
			}
			throw Error("Unexpected fixture job");
		};
		Object.assign(window, {
			isTauri: true,
			__TAURI_INTERNALS__: {
				async invoke(
					command: string,
					args: {
						action?: string;
						body?: Row;
						query?: Row;
						jobId?: number;
						content?: string;
						format?: string;
					},
				) {
					if (command === "connect_runtime") return;
					if (command === "riboloop_status")
						return {
							ready: true,
							model: "fixture",
							head: "fixture",
							depth: 12,
							seed: 44,
							setup_command: "",
						};
					if (command === "export_scientific_result") {
						localStorage.setItem("test-export", args.content ?? "");
						return `Downloads/isd-studio-results.${args.format}`;
					}
					if (command !== "scientific_request")
						throw Error(`Unexpected native call ${command}`);
					const s = read(),
						b = args.body ?? {};
					switch (args.action) {
						case "projects":
							return s.projects;
						case "new_project": {
							const p = { id: s.projects.length + 1, name: String(b.name) };
							s.projects.push(p);
							persist(s);
							return p;
						}
						case "project":
							return {
								...s.projects[0],
								datasets: s.datasets,
								experiments: s.artifacts.length
									? [
											{
												id: 3,
												name: "Fixture training",
												artifacts: s.artifacts,
											},
										]
									: [],
							};
						case "import_dataset": {
							if (
								b.path ||
								typeof b.text !== "string" ||
								typeof b.filename !== "string"
							)
								throw Error("Fixture expects chosen file text");
							const [header, ...lines] = b.text.trim().split(/\r?\n/);
							const keys = header.split(",");
							s.rows = lines.map((line) => {
								const values = Object.fromEntries(
									line.split(",").map((v, i) => [keys[i], v]),
								);
								return {
									id: values.id,
									sequence: values.sequence,
									target: values.target ?? null,
									split: values.split ?? null,
									group: null,
								};
							});
							const d = {
								id: 1,
								name: b.filename,
								source: b.filename,
								record_count: s.rows.length,
							};
							s.datasets = [d];
							persist(s);
							return d;
						}
						case "records":
							return s.rows.slice(
								Number(args.query?.offset ?? 0),
								Number(args.query?.offset ?? 0) +
									Number(args.query?.limit ?? 100),
							);
						case "models":
							return {
								models: [
									{
										id: "10M-Alpha",
										ready: true,
										source: "fixture",
										revision: "fixture-model",
										license: "CC-BY-NC-4.0",
										max_length: 1022,
										width: 640,
										capabilities: ["predict", "embed"],
									},
								],
							};
						case "workflows":
							return {
								workflows: [
									{
										id: "rna_classification",
										task: "function/ncrna_class",
										head_path: "10M-Alpha/function/ncrna_class/seed-44",
										ready: true,
										seed: 44,
										depth: 12,
										available_seeds: [44],
										min_length: 1,
										max_length: 1022,
									},
									{
										id: "rna_protein_binding",
										task: "PUM2_K562",
										ready: true,
										head_path: "PUM2_K562",
										min_length: 100,
										max_length: 100,
										seed: 44,
										available_seeds: [44],
									},
								],
							};
						case "devices":
							return { devices: [{ id: "cpu", name: "CPU" }], default: "cpu" };
						case "jobs":
							return s.jobs;
						case "split":
							return split;
						case "submit": {
							const j: Job = {
								id: s.jobs.length + 1,
								operation: String(b.operation),
								parameters: b.parameters as Row,
								project_id: b.project_id as number | null,
								device: "cpu",
								progress: 0,
								message: "fixture job",
								status: "queued",
								result: null,
								error: null,
							};
							s.jobs.unshift(j);
							persist(s);
							return j;
						}
						case "job": {
							const j = s.jobs.find((x) => x.id === args.jobId);
							if (!j) throw Error("Missing job");
							if (j.status === "queued") {
								j.status = "running";
								j.progress = 0.5;
							} else if (j.status === "running") {
								j.result = initJobResult(j, s);
								j.progress = 1;
								j.status = "succeeded";
							}
							persist(s);
							return j;
						}
						case "cancel": {
							const j = s.jobs.find((x) => x.id === args.jobId);
							if (!j) throw Error("Missing job");
							j.status = "cancelled";
							persist(s);
							return j;
						}
						case "atlas":
							return {
								saes: [
									{
										...sae,
										setup_command:
											"isd-runtime --atlas-resources install fixture-sae",
										evidence_complete: !sessionStorage.getItem("test-partial"),
										evidence_reports: sessionStorage.getItem("test-partial")
											? 0
											: 1,
										evidence_expected: 1,
									},
								],
								concepts: [
									{
										id: "hairpin",
										name: "Hairpin",
										definition: "Fixture structural annotation",
										source: "fixture-release",
									},
								],
								methods: ["sae"],
							};
						case "features":
							return {
								total: 1,
								features: [
									{ index: 23, concepts: [{ id: "hairpin", name: "Hairpin" }] },
								],
							};
						case "probe":
							return {
								weights: [1, 2],
								task: "classification",
								model: "10M-Alpha",
							};
						default:
							throw Error(`Unexpected operation ${args.action}`);
					}
				},
			},
		});
	});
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
