// The inspector beside a viewer, on the made-up project of `/?shell&explorer=…` (docs/design/design-system.md, section 4).
import { expect, type Page, test } from "@playwright/test";
import { DEV, noticesErrors } from "./shell-page";

test.use({ baseURL: DEV, viewport: { width: 1360, height: 860 } });
noticesErrors();

const inspector = (page: Page) => page.locator("[data-region=inspector]");
const list = (page: Page, name: string) =>
	inspector(page).getByRole("list", { name });
const rows = (page: Page, name: string) =>
	list(page, name).locator("[data-sidebar-row]");
const inSidebar = (page: Page, name: string, within = "Results") =>
	page
		.locator("[data-region=sidebar]")
		.getByRole("list", { name: within })
		.getByRole("button", {
			name: new RegExp(`^${name.replaceAll(".", "\\.")}(,|$)`),
		});
async function opens(page: Page) {
	await page.goto("/?shell&agent=idle&explorer=some");
	await page.getByRole("button", { name: "6 more" }).click();
}
async function inspects(page: Page, name: string, within?: string) {
	await opens(page);
	await inSidebar(page, name, within).click();
	await page.keyboard.press("ControlOrMeta+i");
	await expect(inspector(page)).toBeVisible();
}
const thing = (page: Page, kind: "record" | "experiment" | "job") =>
	page.evaluate((kind) => window.shellDev?.opens(kind), kind);

test("of a file it has the place, the size, and each version with who made it and when", async ({
	page,
}) => {
	await inspects(page, "Figure-2");
	await expect(
		inspector(page).getByRole("heading", { name: "Figure-2" }),
	).toBeVisible();
	await expect(inspector(page)).toContainText("figures/fig2_umap.png · 22 KB");
	const names = () =>
		rows(page, "Versions").evaluateAll((all) =>
			all.map((row) => row.getAttribute("aria-label")),
		);
	await expect
		.poll(names)
		.toEqual([
			"Agent, 12 min ago, in view",
			"You, 3 h ago",
			expect.stringMatching(
				/^Outside Studio, \d+ \w+ \d{4}$|^Outside Studio, \d+ \w+$/,
			),
			expect.stringMatching(/^Agent, /),
		]);
	// The first of them says who changed it last, and nothing else does.
	await expect(inspector(page).getByText("12 min ago")).toHaveCount(1);
	// One that Studio has no copy of cannot be opened, and says why.
	const lost = rows(page, "Versions").nth(2);
	await expect(lost).toHaveAttribute("aria-disabled", "true");
	await expect(lost).toHaveAccessibleDescription(
		"The file changed again before Studio had copied it",
	);
	// An earlier one opens beside the latest, and is the one in view then.
	await rows(page, "Versions").nth(1).click();
	await expect(rows(page, "Versions").nth(1)).toHaveAccessibleName(
		"You, 3 h ago, in view",
	);
	await expect(rows(page, "Versions").first()).toHaveAccessibleName(
		"Agent, 12 min ago",
	);
	// Nothing takes it for the file as it is now: not its tab, and not what the region's menu could do with it.
	await expect(page.getByRole("tab", { name: /^Figure-2/ })).toHaveCount(2);
	await expect(page.getByRole("tab", { name: /^Figure-2 · \d/ })).toBeVisible();
	await expect(inspector(page)).toContainText(
		"An earlier version, from 3 h ago",
	);
	await expect(inspector(page)).toContainText("· 21 KB");
	await inspector(page).getByRole("button", { name: "Inspector menu" }).click();
	await expect(page.getByRole("menuitem").first()).toBeVisible();
	await expect(
		page.getByRole("menuitem", { name: /Add to message|Copy path/ }),
	).toHaveCount(0);
});

test("a change is there as it comes, also where Studio found it in the folder", async ({
	page,
}) => {
	await inspects(page, "Top hits");
	await expect(inspector(page)).toContainText("results/top_hits.csv");
	// It was written once: who and when stand there without a list.
	await expect(inspector(page)).toContainText(/You · \d+ \w+/);
	await expect(list(page, "Versions")).toHaveCount(0);
	await page.evaluate(() =>
		window.shellDev?.files?.writes("results/top_hits.csv"),
	);
	await expect(rows(page, "Versions").first()).toHaveAccessibleName(
		"Outside Studio, now, in view",
	);
	await page.evaluate(() =>
		window.shellDev?.files?.agentWrites("results/top_hits.csv"),
	);
	await expect(rows(page, "Versions")).toHaveCount(3);
	await expect(rows(page, "Versions").first()).toHaveAccessibleName(
		"Agent, now, in view",
	);
	// What was read stays where the service says nothing any more.
	await page.evaluate(() => window.shellDev?.files?.away(true));
	await inSidebar(page, "UTR library", "Data").click();
	await expect(inspector(page)).toContainText(
		"Studio's service does not answer",
	);
	await inSidebar(page, "Top hits").click();
	await expect(rows(page, "Versions")).toHaveCount(3);
});

test("a dataset, a record, an experiment and a job lead to each other", async ({
	page,
}) => {
	await inspects(page, "UTR library", "Data");
	await expect(inspector(page)).toContainText(
		"11,840 records · utr_library_2026-12.csv",
	);
	await thing(page, "record");
	await expect(inspector(page)).toContainText("80 nt · record 12");
	await expect(inspector(page)).toContainText(
		/target1\.1763.*group5′ leader, uORF.*splittrain/,
	);
	await thing(page, "job");
	await expect(
		inspector(page).getByRole("heading", { name: "Structure prediction" }),
	).toBeVisible();
	await expect(inspector(page)).toContainText("3 min 20 s · cpu");
	// What was not set is not told.
	await expect(inspector(page)).toContainText("no lonely pairsyes");
	await expect(inspector(page)).not.toContainText("constraint");
	await expect(rows(page, "From")).toHaveText(["UTR library"]);
	await expect(rows(page, "Results")).toHaveText([
		"Switch A with ligand",
		"riboswitch_alignment.afa",
	]);
	// The arrows go through all its rows, and Enter to what one names.
	await rows(page, "From").first().focus();
	await page.keyboard.press("ArrowDown");
	await expect(rows(page, "Results").first()).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(
		inspector(page).getByRole("heading", { name: "Switch A with ligand" }),
	).toBeVisible();
	await rows(page, "Experiment").first().click();
	await expect(rows(page, "From")).toHaveText(["UTR library"]);
	// All that came of it, the first of them at once.
	await expect(rows(page, "Results")).toHaveCount(9);
	await rows(page, "Results").last().click();
	await expect(rows(page, "Results")).toHaveCount(12);
});

test("its menu puts the thing into the message, and copies its path", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await inspects(page, "Figure-2");
	const menu = () =>
		inspector(page).getByRole("button", { name: "Inspector menu" }).click();
	await menu();
	await page.getByRole("menuitem", { name: "Copy path" }).click();
	await expect
		.poll(() =>
			page.evaluate(() => navigator.clipboard.readText()).catch(() => ""),
		)
		.toBe("/projects/utr-study/figures/fig2_umap.png");
	await menu();
	await page.getByRole("menuitem", { name: "Add to message" }).click();
	const box = page.locator("[data-region=agent]").getByRole("textbox");
	await expect(box).toHaveValue(/@Figure-2/);
	// The letters of a record are copied without the gaps that they are read with.
	await thing(page, "record");
	await inspector(page).getByText("GGGAGAAUUC").hover();
	await inspector(page)
		.getByRole("button", { name: "Copy the sequence" })
		.click();
	await expect
		.poll(() =>
			page.evaluate(() => navigator.clipboard.readText()).catch(() => ""),
		)
		.toMatch(/^[ACGU]{80}$/);
});

test("a file that nobody has registered has its place, and one that is gone says so", async ({
	page,
}) => {
	await inspects(page, "README.md", "Files");
	await expect(
		inspector(page).getByRole("heading", { name: "README.md" }),
	).toBeVisible();
	// Nobody was heard to write it: its folder says how large it is, and since when.
	await expect(inspector(page).locator("[data-region-body]")).toHaveText(
		/^900 bytes\d+ \w+( \d+)?$/,
	);
	await page.evaluate(() => window.shellDev?.files?.agentWrites("README.md"));
	await expect(inspector(page)).toContainText("1.5 KB");
	await expect(inspector(page)).toContainText("Agent · now");
	await page.evaluate(() => window.shellDev?.files?.removes("README.md"));
	await expect(inspector(page)).toContainText("The file is not there any more");
	await inSidebar(page, "Top hits").click();
	await expect(inspector(page)).toContainText("results/top_hits.csv");
	await page.evaluate(() =>
		window.shellDev?.files?.removes("results/top_hits.csv"),
	);
	await expect(inspector(page)).toContainText("The file is not there any more");
	// Without a tab that it can tell of there is none.
	await page.getByRole("tab", { name: "Stand-in viewer" }).click();
	await expect(inspector(page)).toHaveCount(0);
});

test("a file that is there again has its own size, or none", async ({
	page,
}) => {
	await page.goto("/?shell&agent=idle&explorer=many");
	await expect(inSidebar(page, "README.md", "Files")).toBeVisible();
	await page.keyboard.press("ControlOrMeta+k");
	await page.getByRole("combobox").fill("UTR11950");
	await expect(page.getByRole("option")).toHaveCount(1);
	await page.keyboard.press("Enter");
	await page.keyboard.press("ControlOrMeta+i");
	await expect(inspector(page)).toContainText("4.6 KB");
	const path = "results/folds/UTR11950.ct";
	await page.evaluate(
		(path) => window.shellDev?.files?.agentRemoves(path),
		path,
	);
	await expect(inspector(page)).toContainText("The file is not there any more");
	await page.evaluate(
		(path) => window.shellDev?.files?.agentWrites(path),
		path,
	);
	await expect(inspector(page)).toContainText("Agent · now");
	await expect(inspector(page)).not.toContainText("4.6 KB");
});

test("results of one name are told apart where an experiment lists them", async ({
	page,
}) => {
	await opens(page);
	for (const n of [1, 2])
		await page.evaluate(
			(n) => window.shellDev?.files?.registers(`results/run${n}/metrics.json`),
			n,
		);
	await thing(page, "experiment");
	await page.keyboard.press("ControlOrMeta+i");
	await rows(page, "Results").last().click();
	await expect(rows(page, "Results").filter({ hasText: "run" })).toHaveText([
		"run1/metrics.json",
		"run2/metrics.json",
	]);
});

test("where nothing is in front that it can tell of it goes, and all else stays", async ({
	page,
}) => {
	const errors: string[] = [];
	page.on("pageerror", ({ message }) => errors.push(message));
	const files = page
		.locator("[data-region=sidebar]")
		.getByRole("list", { name: "Files" });
	await inspects(page, "README.md", "Files");
	await page.getByRole("tab", { name: "Stand-in viewer" }).click();
	await expect(inspector(page)).toHaveCount(0);
	await expect(files).toBeVisible();
	// It is there again with the next thing, and goes with the last one.
	await inSidebar(page, "README.md", "Files").click();
	await expect(inspector(page)).toBeVisible();
	await rows(page, "Versions").first().waitFor({ state: "detached" });
	await page.getByRole("tab", { name: "README.md" }).focus();
	await page.keyboard.press("Delete");
	await expect(page.getByRole("tab", { name: "README.md" })).toHaveCount(0);
	await expect(files).toBeVisible();
	await expect(page.locator(":focus")).toHaveCount(1);
	expect(errors).toEqual([]);
});
