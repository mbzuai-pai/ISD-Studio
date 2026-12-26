import { expect, type Page, test } from "@playwright/test";
import {
	type FixtureOptions,
	fixtureOptions,
	installFixture,
} from "../src/fixture/runtime";

async function open(page: Page, hash: string, options: FixtureOptions = {}) {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.addInitScript(installFixture, fixtureOptions(options));
	await page.goto(`/#${hash}`);
	return errors;
}

function store(page: Page) {
	return page.evaluate(
		() =>
			JSON.parse(localStorage.getItem("test-store") ?? "{}") as {
				jobs: { operation: string }[];
			},
	);
}

const projects = (page: Page) =>
	page.evaluate(
		() =>
			(
				JSON.parse(localStorage.getItem("test-store") ?? "{}") as {
					projects?: { name: string }[];
				}
			).projects ?? [],
	);

test("a dataset of 300,000 records shows its preview", async ({ page }) => {
	// WebKit, which runs the desktop app on macOS and Linux, rejects a call with more than 65,536 arguments, and V8
	// overflows its stack at a few hundred thousand: per-record values must never be spread into one call.
	const errors = await open(page, "projects", {
		seed: "demo",
		largeDataset: 300_000,
	});
	await expect(
		page.getByRole("heading", { name: "large.csv · Record preview" }),
	).toBeVisible();
	await expect(page.getByText("Showing 20 of 300,000 records")).toBeVisible({
		timeout: 30_000,
	});
	await expect(page.getByText("4–120")).toBeVisible();
	expect(errors).toEqual([]);
});

test("a page that fails to render keeps the shell and can be left", async ({
	page,
}) => {
	await open(page, "projects", { seed: "demo", malformedRecords: true });
	await expect(
		page.getByRole("heading", { name: "This page could not be shown" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Jobs", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Jobs" })).toBeVisible();
	await page.getByRole("button", { name: "Projects", exact: true }).click();
	await page.reload();
	await expect(
		page.getByRole("navigation", { name: "Workspace navigation" }),
	).toBeVisible();
	await expect(
		page.getByRole("heading", { name: "This page could not be shown" }),
	).toBeVisible();
});

test("an existing workspace never flashes the first-run screen", async ({
	page,
}) => {
	await open(page, "projects", { seed: "demo", delay: { projects: 1500 } });
	await expect(page.getByText("Loading projects…")).toBeAttached();
	await expect(page.getByText("Start your first project")).toHaveCount(0);
	await expect(
		page.getByRole("heading", { name: "ncRNA pilot" }),
	).toBeVisible();
	await expect(page.getByText("Start your first project")).toHaveCount(0);
});

test("a failed projects request shows the error, not the create form", async ({
	page,
}) => {
	await open(page, "projects", { seed: "demo", fail: ["projects"] });
	await expect(page.getByRole("alert")).toContainText(
		"The local runtime did not answer (projects).",
	);
	await expect(page.getByLabel("New project name")).toHaveCount(0);
});

test("run and export shortcuts do nothing while a dialog is open", async ({
	page,
}) => {
	await open(page, "projects");
	await page.getByLabel("New project name").fill("QA project");
	await page
		.getByRole("button", { name: "Create project", exact: true })
		.click();
	await page.getByLabel("Dataset file").setInputFiles({
		name: "qa.csv",
		mimeType: "text/csv",
		buffer: Buffer.from("id,sequence\nfirst,ACGU\nsecond,CUGA"),
	});
	await page
		.getByRole("button", { name: "Import dataset", exact: true })
		.click();
	await expect(
		page.getByRole("heading", { name: "qa.csv · Record preview" }),
	).toBeVisible();
	await page.getByRole("button", { name: "Predict", exact: true }).click();
	await page.getByRole("button", { name: "Run prediction" }).click();
	await expect(
		page.getByRole("button", { name: "Export results" }),
	).toBeVisible();
	expect((await store(page)).jobs).toHaveLength(1);

	await page.getByRole("button", { name: /Switch project/ }).click();
	await page.getByRole("option", { name: "New project" }).click();
	const name = page.getByLabel("Project name", { exact: true });
	await name.fill("Second project");
	await name.press("ControlOrMeta+e");
	await name.press("ControlOrMeta+Enter");
	// Give a wrongly delivered shortcut time to submit or export before checking that nothing happened.
	await page.waitForTimeout(500);
	expect((await store(page)).jobs).toHaveLength(1);
	expect(await page.evaluate(() => localStorage.getItem("test-export"))).toBe(
		null,
	);

	// The same shortcuts still work from the page once the dialog is closed.
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await page.getByRole("heading", { name: "Predict", exact: true }).click();
	await page.keyboard.press("ControlOrMeta+Enter");
	await expect.poll(async () => (await store(page)).jobs.length).toBe(2);
});

test("Escape in New project, then Enter, and no project is created", async ({
	page,
}) => {
	await open(page, "projects", { seed: "demo" });
	const switcher = page.getByRole("button", { name: /Switch project$/ });
	const dialog = page.getByRole("dialog", { name: "New project" });
	const { length } = await projects(page);
	for (const pause of [0, 40, 80, 120]) {
		await switcher.click();
		await page.getByRole("option", { name: "New project" }).click();
		await dialog.getByRole("textbox").fill("Dismissed");
		await page.keyboard.press("Escape");
		await page.waitForTimeout(pause);
		await page.keyboard.press("Enter");
		await page.waitForTimeout(300);
		expect(await projects(page), `${pause} ms`).toHaveLength(length);
		// Focus may be back on the switcher by then, and Enter opens it.
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);
	}
});

test("⌘/Ctrl+. cancels a running job from the Jobs page", async ({ page }) => {
	await open(page, "jobs", { seed: "demo" });
	const row = page.getByRole("row", { name: /#4/ });
	await expect(row).toContainText("Running");
	await page.getByRole("heading", { name: "Jobs", exact: true }).click();
	await page.keyboard.press("ControlOrMeta+.");
	await expect(page.getByText("Stop job #4?")).toBeVisible();
	await page.getByRole("button", { name: "Stop job" }).click();
	await expect(row).toContainText("Cancelled");
});

test("app shortcuts work while a row action has focus", async ({ page }) => {
	await open(page, "jobs", { seed: "demo" });
	await page
		.getByRole("button", { name: /Open in Atlas/ })
		.first()
		.focus();
	await page.keyboard.press("ControlOrMeta+k");
	await expect(
		page.getByRole("combobox", {
			name: "Search pages, records or Atlas features",
		}),
	).toBeVisible();
});
