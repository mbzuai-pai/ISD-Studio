import { expect, type Page, test } from "@playwright/test";
import { installFixture } from "../src/fixture/runtime";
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
	await page.addInitScript(installFixture, {
		strict: true,
		provider: { ...status, ready, readyAfterCheck: true },
		prediction: output,
	});
	await page.goto("/");
}

test("a missing provider shows the separately licensed setup and can be rechecked", async ({
	page,
}) => {
	await openWorkspace(page, false);
	await expect(
		page.getByRole("figure", { name: "Setup command" }).locator("pre"),
	).toHaveText(status.setup_command);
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

test("the run shortcut ignores open dialogs and the shell around the page", async ({
	page,
}) => {
	await page.addInitScript(installFixture, {
		provider: status,
		prediction,
	});
	// Count native prediction calls, so a run that fails still shows up.
	await page.addInitScript(() => {
		const w = window as unknown as {
			predictCalls: number;
			__TAURI_INTERNALS__: {
				invoke: (command: string, args?: unknown) => Promise<unknown>;
			};
		};
		w.predictCalls = 0;
		const bridge = w.__TAURI_INTERNALS__;
		const invoke = bridge.invoke.bind(bridge);
		bridge.invoke = (command, args) => {
			if (command === "predict_sequence") w.predictCalls++;
			return invoke(command, args);
		};
	});
	const calls = () =>
		page.evaluate(
			() => (window as unknown as { predictCalls: number }).predictCalls,
		);
	// Visit Projects first so the runtime is connected and the switcher offers New project.
	await page.goto("/#projects");
	await expect(page.getByLabel("New project name")).toBeVisible();
	await page
		.getByRole("button", { name: "Single sequence", exact: true })
		.click();
	const input = page.getByRole("textbox", { name: "RNA sequence" });
	await input.fill("ACGU");
	await expect(page.getByRole("button", { name: "Run locally" })).toBeEnabled();

	await page.getByRole("button", { name: /Switch project/ }).click();
	await page.getByRole("option", { name: "New project" }).click();
	await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
	await page.getByLabel("Project name").press("ControlOrMeta+Enter");
	await page.waitForTimeout(300);
	expect(await calls()).toBe(0);
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);

	await page.getByRole("button", { name: "Predict", exact: true }).focus();
	await page.keyboard.press("ControlOrMeta+Enter");
	await page.waitForTimeout(300);
	expect(await calls()).toBe(0);
	await expect(page.getByText("No result yet")).toBeVisible();

	await input.press("ControlOrMeta+Enter");
	await expect(
		page.getByRole("table", { name: "Ranked probabilities" }),
	).toBeVisible();
	expect(await calls()).toBe(1);
});
