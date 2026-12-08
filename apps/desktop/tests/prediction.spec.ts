import { expect, type Page, test } from "@playwright/test";
import type { Prediction, ProviderStatus } from "../src/prediction";

const status: ProviderStatus = {
	ready: true,
	setup_command: "isd-runtime --install-riboloop",
	model: "test-model",
	head: "test-head",
	depth: 12,
	seed: 44,
};
const prediction: Prediction = {
	sequence: "ACGU",
	model: status.model,
	model_revision: "model-test-revision",
	head: status.head,
	head_revision: "head-test-revision",
	runtime_revision: "runtime-test-revision",
	depth: status.depth,
	seed: status.seed,
	device: "cpu",
	data_source: "user input",
	scores: [
		{ label: "Class A", probability: 0.875 },
		{ label: "Class B", probability: 0.125 },
	],
};

// The browser fixture exercises React and IPC arguments. Native installation
// and numerical comparisons are exercised separately with the real provider.
async function openWorkspace(page: Page, ready = true, output = prediction) {
	await page.addInitScript(
		({ status, prediction }) => {
			let checks = 0;
			Object.assign(window, {
				isTauri: true,
				__TAURI_INTERNALS__: {
					async invoke(
						command: string,
						args: { sequence?: string; prediction?: Prediction },
					) {
						if (command === "connect_runtime") return;
						if (command === "riboloop_status") {
							return { ...status, ready: status.ready || checks++ > 0 };
						}
						if (
							command === "predict_sequence" &&
							args.sequence === prediction.sequence
						)
							return prediction;
						if (command === "export_prediction" && args.prediction) {
							if (
								JSON.stringify(args.prediction) !== JSON.stringify(prediction)
							)
								throw Error("Export content mismatch");
							return "/Downloads/isd-studio-prediction.json";
						}
						throw Error("Unexpected invocation");
					},
				},
			});
		},
		{ status: { ...status, ready }, prediction: output },
	);
	await page.goto("/");
}

test("a missing provider shows the separately licensed setup and can be rechecked", async ({
	page,
}) => {
	await openWorkspace(page, false);
	await expect(
		page.getByRole("textbox", { name: "Setup command" }),
	).toHaveValue(status.setup_command);
	await expect(page.getByText(/PolyForm Noncommercial 1.0.0/)).toBeVisible();
	await page.getByRole("button", { name: "Load example" }).click();
	await expect(
		page.getByRole("button", { name: "Run locally" }),
	).toBeDisabled();
	await page.getByRole("button", { name: "Check again" }).click();
	await expect(page.getByRole("button", { name: "Run locally" })).toBeEnabled();
});

test("input validation, ranked scores, exact export and editing after prediction", async ({
	page,
}) => {
	await openWorkspace(page);
	const input = page.getByRole("textbox", { name: "RNA sequence" });
	const run = page.getByRole("button", { name: "Run locally" });
	await expect(run).toBeDisabled();
	await input.fill("ACXT");
	await expect(page.getByText(/Use A, C, G, or U only/)).toBeVisible();
	await expect(run).toBeDisabled();
	await input.fill("A".repeat(1023));
	await expect(page.getByText(/Use at most 1,022 nucleotides/)).toBeVisible();
	await expect(run).toBeDisabled();
	await input.fill("ac\ngu");
	await run.click();
	await expect(page.getByRole("table").getByRole("row").nth(1)).toContainText(
		"Class A",
	);
	await expect(page.getByRole("cell", { name: "0.875" })).toBeVisible();
	await page.getByRole("button", { name: "Export JSON" }).click();
	await expect(
		page.getByText(/Saved to .*isd-studio-prediction.json/),
	).toBeVisible();
	await input.fill("UU");
	await expect(page.getByRole("button", { name: "Export JSON" })).toHaveCount(
		0,
	);
});

test("extreme probabilities retain a nonzero signal without presenting certainty", async ({
	page,
}) => {
	await openWorkspace(page, true, {
		...prediction,
		scores: [
			{ label: "Class A", probability: 0.99999535 },
			{ label: "Class B", probability: 0.00000465 },
		],
	});
	await page.getByRole("textbox", { name: "RNA sequence" }).fill("ACGU");
	await page.getByRole("button", { name: "Run locally" }).click();
	const table = page.getByRole("table", { name: "Ranked probabilities" });
	await expect(
		table.getByRole("cell", { name: ">0.999", exact: true }),
	).toHaveAttribute("title", "0.99999535");
	await expect(
		table.getByRole("cell", { name: "4.65e-6", exact: true }),
	).toHaveAttribute("title", "0.00000465");
});
