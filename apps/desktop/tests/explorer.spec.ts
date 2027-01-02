// Data, Results and Files in the sidebar (docs/design/design-system.md, section 4), on the shell's page with a made-up project.
import { expect, type Page, test } from "@playwright/test";
import { DEV, noticesErrors } from "./shell-page";

test.use({ baseURL: DEV, viewport: { width: 1360, height: 860 } });
noticesErrors();

const section = (page: Page, name: string) =>
	page.locator(`[data-section="${name}"]`);
const row = (page: Page, name: string, within = "Files") =>
	section(page, within).getByRole("button", {
		name: new RegExp(`^${name.replaceAll(".", "\\.")}(,|$)`),
	});
const names = (page: Page, within = "Files") =>
	section(page, within).locator("[data-sidebar-row] [data-name]");
const files = (
	page: Page,
	does: "writes" | "agentWrites" | "removes" | "agentRemoves",
	...paths: string[]
) =>
	page.evaluate(([does, paths]) => window.shellDev?.files?.[does](...paths), [
		does,
		paths,
	] as const);
/** What is told to who does not see it. */
const said = (page: Page) => page.locator("[data-slot=announcer]");
async function opens(page: Page, has = "some") {
	await page.goto(`/?shell&agent=idle&explorer=${has}`);
	if (has !== "nothing") await expect(row(page, "analysis")).toBeVisible();
}

test("what a project holds is listed: its data, what was made last, and its folder", async ({
	page,
}) => {
	await opens(page);
	await expect(names(page, "Data")).toHaveText([
		"UTR library",
		"Riboswitch family",
		"tRNA controls",
	]);
	await expect(row(page, "UTR library", "Data")).toHaveAccessibleDescription(
		"11,840 records",
	);
	// The newest of the results first, and the rest with one press.
	await expect(names(page, "Results")).toHaveText([
		"rep1.csv",
		"reviewer 2.md",
		"fig2_umap_labelled.png",
		"fig10_controls.png",
		"probe_layer12.safetensors",
		"6 more",
	]);
	await row(page, "6 more", "Results").click();
	await expect(names(page, "Results")).toHaveCount(12);
	await expect(names(page, "Results").nth(10)).toHaveText("embeddings.npy");
	await row(page, "Fewer", "Results").click();
	await expect(names(page, "Results")).toHaveCount(6);
	// Folders come first, and hidden files when they are asked for.
	await expect(names(page)).toHaveText([
		"analysis",
		"data",
		"figures",
		"models",
		"results",
		"environment.yml",
		"README.md",
	]);
	await section(page, "Files").getByRole("heading").hover();
	await page.getByRole("button", { name: "Files menu" }).click();
	await page
		.getByRole("menuitemcheckbox", { name: "Show hidden files" })
		.click();
	await expect(names(page)).toContainText([".gitignore"]);
	await page.reload();
	await expect(names(page)).toContainText([".gitignore"]);
});

test("a folder is read when it is opened, and is open the next time too", async ({
	page,
}) => {
	await opens(page);
	const asked = () => page.evaluate(() => window.shellDev?.files?.asked);
	expect(await asked()).not.toContain("/figures");
	await row(page, "figures").click();
	await expect(row(page, "fig10_controls.png")).toBeVisible();
	expect(await asked()).toContain("/figures");
	expect(await asked()).not.toContain("/figures/drafts");
	await expect(row(page, "figures")).toHaveAttribute("aria-expanded", "true");
	await page.reload();
	await expect(row(page, "fig10_controls.png")).toBeVisible();
	await row(page, "figures").click();
	await expect(row(page, "fig10_controls.png")).toHaveCount(0);
});

test("what changes in the folder is seen where it is, and until somebody has looked at it", async ({
	page,
}) => {
	await opens(page);
	await row(page, "figures").click();
	await expect(row(page, "fig2_umap.png")).toBeVisible();
	await files(
		page,
		"writes",
		"figures/fig3.svg",
		"figures/fig2_umap.png",
		"results/new.csv",
		"results/embeddings.npy",
	);
	await expect(row(page, "fig3.svg")).toHaveAccessibleName(
		"fig3.svg, new outside Studio",
	);
	await expect(row(page, "fig2_umap.png")).toHaveAccessibleName(
		"fig2_umap.png, changed outside Studio",
	);
	await expect(row(page, "fig1_overview.svg")).toHaveAccessibleName(
		"fig1_overview.svg",
	);
	// What is folded away is counted at its folder.
	await expect(row(page, "results")).toHaveAccessibleName("results, 2 changed");
	await row(page, "results").click();
	await expect(row(page, "results")).toHaveAccessibleName("results");
	await expect(row(page, "embeddings.npy")).toHaveAccessibleName(
		"embeddings.npy, changed outside Studio",
	);
	await row(page, "fig3.svg").click();
	await expect(row(page, "fig3.svg")).toHaveAccessibleName("fig3.svg, in view");
	await row(page, "fig2_umap.png").click();
	await expect(row(page, "fig3.svg")).toHaveAccessibleName("fig3.svg");
});

test("what is removed stays where it was until it is pressed, and many of them are one row", async ({
	page,
}) => {
	await opens(page);
	await row(page, "figures").click();
	await row(page, "drafts").click();
	await expect(row(page, "fig2_v0.png")).toBeVisible();
	await files(page, "agentRemoves", "figures/fig2_umap.png");
	await expect(row(page, "fig2_umap.png")).toHaveAccessibleName(
		"fig2_umap.png, removed by an agent",
	);
	await expect(names(page)).toContainText([
		"fig1_overview.svg",
		"fig2_umap.png",
		"fig2_umap_labelled.png",
		"fig10_controls.png",
	]);
	// What was registered is among the results, and says so there as well.
	await row(page, "6 more", "Results").click();
	await expect(row(page, "Figure-2", "Results")).toHaveAccessibleName(
		"Figure-2, removed by an agent",
	);
	// A folder that goes with all that it had is one thing.
	await files(page, "removes", "figures/drafts/fig2_v0.png");
	await expect(row(page, "drafts")).toHaveAccessibleName(
		"drafts, removed outside Studio",
	);
	await expect(row(page, "fig2_v0.png")).toHaveCount(0);
	await row(page, "drafts").click();
	await expect(row(page, "drafts")).toHaveCount(0);
	await row(page, "fig2_umap.png").click();
	await expect(row(page, "fig2_umap.png")).toHaveCount(0);
	// It is no result any more, and that stays told.
	await expect(row(page, "Figure-2", "Results")).toHaveAccessibleName(
		"Figure-2, missing",
	);
	// And no message can name it.
	await row(page, "Figure-2", "Results").click({ button: "right" });
	await expect(page.getByRole("menuitem", { name: "Copy path" })).toBeVisible();
	await expect(
		page.getByRole("menuitem", { name: "Add to message" }),
	).toHaveCount(0);
	await page.keyboard.press("Escape");
	// What came and went while nobody looked is not told.
	await files(page, "writes", "figures/passing.png");
	await expect(row(page, "passing.png")).toHaveAccessibleName(
		"passing.png, new outside Studio",
	);
	await files(page, "removes", "figures/passing.png");
	await expect(row(page, "passing.png")).toHaveCount(0);
	await row(page, "analysis").click();
	await files(
		page,
		"removes",
		"analysis/01_library_overview.py",
		"analysis/02_shape_vs_translation.py",
		"analysis/umap.py",
		"analysis/notes/reviewer 2.md",
		"analysis/notes/2026-12-18 meeting.md",
		"environment.yml",
	);
	await expect(row(page, "environment.yml")).toHaveAccessibleName(
		"environment.yml, removed outside Studio",
	);
	await expect(row(page, "analysis")).toHaveAccessibleName(
		"analysis, removed outside Studio",
	);
	await files(
		page,
		"removes",
		"results/embeddings.npy",
		"results/top_hits.csv",
		"results/riboswitch_alignment.afa",
		"README.md",
		"data/utr_library.fasta",
		"data/shape/rep1.csv",
	);
	await expect(row(page, "10 files")).toHaveAccessibleName(
		"10 files, removed outside Studio",
	);
	await expect(row(page, "data")).toHaveAccessibleName("data, 2 changed");
	// Where it was not one of them alone nobody is named.
	await files(
		page,
		"agentRemoves",
		"models/probe_layer12.safetensors",
		"models/training.log",
	);
	await expect(row(page, "12 files")).toHaveAccessibleName("12 files, removed");
});

test("the first file of a folder stays before the files when it is removed, also where a folder comes", async ({
	page,
}) => {
	await opens(page);
	await row(page, "figures").click();
	await expect(row(page, "fig1_overview.svg")).toBeVisible();
	await files(page, "removes", "figures/fig1_overview.svg");
	await expect(row(page, "fig1_overview.svg")).toContainText("removed");
	await files(page, "writes", "figures/supplement/a.csv");
	await expect(row(page, "supplement")).toBeVisible();
	await expect(names(page)).toHaveText([
		"analysis",
		"data",
		"figures",
		"drafts",
		"supplement",
		"fig1_overview.svg",
		"fig2_umap.png",
		"fig2_umap_labelled.png",
		"fig10_controls.png",
		"models",
		"results",
		"environment.yml",
		"README.md",
	]);
});

test("a file that is written over says so in both lists, however long its name is, and not after one of them was opened", async ({
	page,
}) => {
	await opens(page);
	await row(page, "6 more", "Results").click();
	await row(page, "figures").click();
	await files(page, "agentWrites", "figures/fig2_umap_labelled.png");
	const long = row(page, "fig2_umap_labelled.png");
	const result = row(page, "fig2_umap_labelled.png", "Results");
	for (const one of [long, result]) {
		await expect(one).toHaveAccessibleName(
			"fig2_umap_labelled.png, changed by an agent",
		);
		const value = one.locator("[data-slot=row-value]");
		// The name gives way, and its end stays too.
		const [seen, all] = await Promise.all([
			value.boundingBox(),
			one.boundingBox(),
		]);
		if (!seen || !all) throw new Error("no row");
		expect(seen.x + seen.width).toBeLessThanOrEqual(all.x + all.width);
		expect(seen.y + seen.height).toBeLessThanOrEqual(all.y + all.height);
		await one.hover();
		await expect(value).toBeInViewport({ ratio: 1 });
	}
	const end = long.getByText("lled.png");
	await expect(end).toBeInViewport({ ratio: 1 });
	expect(await end.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
	await result.click();
	await expect(result).toHaveAccessibleName("fig2_umap_labelled.png, in view");
	await expect(long).toHaveAccessibleName("fig2_umap_labelled.png, in view");
	// One with a name of its own is found by its file.
	await files(page, "writes", "figures/fig2_umap.png");
	await expect(row(page, "Figure-2", "Results")).toHaveAccessibleName(
		"Figure-2, changed outside Studio",
	);
	await row(page, "fig2_umap.png").click();
	await expect(row(page, "Figure-2", "Results")).toHaveAccessibleName(
		"Figure-2, in view",
	);
});

test("a result that an agent registers comes first, and the section with the first one", async ({
	page,
}) => {
	await opens(page, "nothing");
	await expect(page.getByText("Sessions").first()).toBeVisible();
	for (const name of ["Data", "Results", "Files"])
		await expect(section(page, name)).toHaveCount(0);
	await files(page, "writes", "figures/fig1.png");
	await expect(names(page)).toHaveText(["figures"]);
	await page.evaluate(() =>
		window.shellDev?.files?.registers("figures/fig1.png", "Figure-1"),
	);
	await expect(names(page, "Results")).toHaveText(["Figure-1"]);
	await page.evaluate(() => window.shellDev?.files?.registers("b.csv"));
	await expect(names(page, "Results")).toHaveText(["b.csv", "Figure-1"]);
});

test("what an agent made has its sign until somebody has looked at it", async ({
	page,
}) => {
	await opens(page);
	const sign = (name: string, within?: string) =>
		row(page, name, within).locator("[data-slot=row-value] svg");
	await row(page, "figures").click();
	await files(page, "agentWrites", "figures/fig3.svg");
	await expect(row(page, "fig3.svg")).toHaveAccessibleName(
		"fig3.svg, new by an agent",
	);
	await expect(sign("fig3.svg")).toHaveCount(1);
	// Whoever wrote over it since is the one that counts, and it is still new.
	await files(page, "writes", "figures/fig3.svg");
	await expect(row(page, "fig3.svg")).toHaveAccessibleName(
		"fig3.svg, new outside Studio",
	);
	await expect(sign("fig3.svg")).toHaveCount(0);
	// A result has it in the list of results, and the front tab takes it away.
	await page.evaluate(() => window.shellDev?.files?.registers("volcano.svg"));
	await expect(row(page, "volcano.svg", "Results")).toHaveAccessibleName(
		"volcano.svg, new by an agent",
	);
	await expect(sign("volcano.svg", "Results")).toHaveCount(1);
	// It is the same thing in its folder, and was seen there too.
	await files(page, "agentWrites", "volcano.svg");
	await expect(row(page, "volcano.svg")).toHaveAccessibleName(
		"volcano.svg, new by an agent",
	);
	await row(page, "volcano.svg", "Results").click();
	await expect(row(page, "volcano.svg")).toHaveAccessibleName(
		"volcano.svg, in view",
	);
	await expect(row(page, "volcano.svg", "Results")).toHaveAccessibleName(
		"volcano.svg, in view",
	);
});

test("the path of a file or a folder is copied from its row", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await opens(page);
	const copies = async (name: string) => {
		await row(page, name).click({ button: "right" });
		await page.getByRole("menuitem", { name: "Copy path" }).click();
	};
	const copied = () =>
		page.evaluate(() => navigator.clipboard.readText()).catch(() => "");
	await row(page, "figures").click();
	await copies("fig2_umap.png");
	// As every other program takes it.
	await expect.poll(copied).toBe("/projects/utr-study/figures/fig2_umap.png");
	await expect(page.getByText("Path copied").first()).toBeVisible();
	// Nothing was opened.
	await expect(page.getByRole("tab", { name: "fig2_umap.png" })).toHaveCount(0);
	await copies("drafts");
	await expect.poll(copied).toBe("/projects/utr-study/figures/drafts");
	await row(page, "rep1.csv", "Results").click({ button: "right" });
	await page.getByRole("menuitem", { name: "Copy path" }).click();
	await expect.poll(copied).toBe("/projects/utr-study/data/shape/rep1.csv");
});

test("a dataset or a result goes into the message from its row", async ({
	page,
}) => {
	await opens(page);
	const box = page.locator("[data-region=agent]").getByRole("textbox");
	await box.fill("Compare with the others");
	await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(7, 7));
	const adds = async (name: string, within: string) => {
		await row(page, name, within).click({ button: "right" });
		await page.getByRole("menuitem", { name: "Add to message" }).click();
	};
	await adds("UTR library", "Data");
	await expect(box).toHaveValue("Compare @UTR library with the others");
	await expect(box).toBeFocused();
	// Whoever writes on does so behind it.
	await page.keyboard.type("and ");
	await expect(box).toHaveValue("Compare @UTR library and with the others");
	// Also where the panel was closed.
	await page.keyboard.press("ControlOrMeta+Shift+A");
	await expect(box).toBeHidden();
	await row(page, "probe_layer12.safetensors", "Results").hover();
	await page
		.getByRole("button", { name: "Actions for probe_layer12.safetensors" })
		.click();
	await page.getByRole("menuitem", { name: "Add to message" }).click();
	await expect(box).toBeFocused();
	await expect(box).toHaveValue(/@probe_layer12\.safetensors/);
	await box.press("Enter");
	const referred = await page.evaluate(() =>
		window.shellDev?.referred()?.map(({ kind, name }) => `${kind} ${name}`),
	);
	expect(referred).toEqual([
		"dataset UTR library",
		"artifact probe_layer12.safetensors",
	]);
});

test("a row that is dragged to the message is named where it is let go", async ({
	page,
}) => {
	await opens(page);
	const agent = page.locator("[data-region=agent]");
	const box = agent.getByRole("textbox");
	await box.fill("Compare  with the others");
	const from = await row(page, "tRNA controls", "Data").boundingBox();
	const to = await box.boundingBox();
	if (!from || !to) throw new Error("nothing to drag");
	const card = page.locator("[data-slot=composer]");
	await page.mouse.move(from.x + 60, from.y + 12);
	await page.mouse.down();
	await page.mouse.move(from.x + 90, from.y + 20, { steps: 3 });
	await page.mouse.move(to.x + to.width - 6, to.y + 14, { steps: 5 });
	await page.mouse.move(to.x + to.width - 8, to.y + 16);
	await expect(card).toHaveAttribute("data-over");
	await page.mouse.up();
	await expect(card).not.toHaveAttribute("data-over");
	// Behind the last word: nothing stands there.
	await expect(box).toHaveValue("Compare  with the others @tRNA controls ");
	await expect(box).toBeFocused();
	// On the card beside the words it goes to the caret, and one that is let go elsewhere goes nowhere.
	await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(7, 7));
	const { height } = (await card.boundingBox()) ?? { height: 0 };
	await row(page, "rep1.csv", "Results").dragTo(card, {
		targetPosition: { x: 200, y: height - 8 },
		force: true,
	});
	await expect(box).toHaveValue(
		"Compare @rep1.csv  with the others @tRNA controls ",
	);
	await row(page, "UTR library", "Data").dragTo(
		page.locator("[data-region=canvas]"),
	);
	await expect(box).not.toHaveValue(/UTR library/);
	await box.press("Enter");
	const referred = await page.evaluate(() =>
		window.shellDev?.referred()?.map(({ kind, name }) => `${kind} ${name}`),
	);
	expect(referred?.sort()).toEqual([
		"artifact rep1.csv",
		"dataset tRNA controls",
	]);
});

test("any file is found by parts of its path, also in a folder that nobody has opened", async ({
	page,
}) => {
	await opens(page);
	await page.keyboard.press("ControlOrMeta+k");
	const search = page.getByRole("combobox");
	const offered = page.getByRole("option");
	await expect(offered.filter({ hasText: "UTR library" })).toContainText(
		"11,840 records",
	);
	await search.fill("fig2");
	// What lies in the folder, with where it lies: those first whose name has it. What is listed as a result is not there again.
	await expect(
		page.getByRole("group", { name: "Results" }).getByRole("option"),
	).toHaveText(["fig2_umap_labelled.png"]);
	const files = page.getByRole("group", { name: "Files" });
	await expect(files.getByRole("option")).toHaveText([
		"fig2_umap.png, figures",
		"fig2_v0.png, figures/drafts",
	]);
	await search.fill("shape rep");
	await expect(files.getByRole("option")).toHaveText([
		"rep1.csv, data/shape",
		"rep2.csv, data/shape",
	]);
	// What the last words have found is not offered for others.
	const asked = () => page.evaluate(() => window.shellDev?.files?.asked.at(-1));
	await page.evaluate(() => window.shellDev?.files?.away(true));
	await search.fill("shape rep2");
	await expect(files.getByRole("option")).toHaveText(["rep2.csv, data/shape"]);
	await search.fill("shape rep3");
	await expect(offered).toHaveCount(0);
	await expect.poll(asked).toBe("find shape rep3");
	// It is not known, and that is no "nothing".
	await expect(
		page.getByRole("dialog").getByText("Studio's service does not answer"),
	).toBeVisible();
	await expect(page.getByText("Nothing matches.")).toHaveCount(0);
	await page.evaluate(() => window.shellDev?.files?.away(false));
	await search.fill("shape rep4");
	await expect(page.getByText("Nothing matches.")).toBeVisible();
	// The whole path, as another program has it, finds it as well.
	await search.fill("/projects/utr-study/figures/drafts/fig2_v0.png");
	await expect(files.getByRole("option")).toHaveCount(1);
	await page.keyboard.press("Enter");
	await expect(page.getByRole("tab", { name: "fig2_v0.png" })).toBeVisible();
	// And it is seen where it lies.
	await expect(row(page, "fig2_v0.png")).toBeInViewport({ ratio: 1 });
	await expect(row(page, "fig2_v0.png")).toHaveAccessibleName(
		"fig2_v0.png, in view",
	);
	// The next time nothing of it is left.
	await page.keyboard.press("ControlOrMeta+k");
	await expect(search).toHaveValue("");
	await expect(files).toHaveCount(0);
});

test("a folder of thousands of files comes in parts", async ({ page }) => {
	await opens(page, "many");
	await row(page, "results").click();
	await row(page, "folds").click();
	await expect(row(page, "UTR00200.ct")).toBeVisible();
	await expect(row(page, "UTR00201.ct")).toHaveCount(0);
	await row(page, "11,800 more").click();
	// Ten thousand with one press, of which those near the sight are drawn.
	await expect(row(page, "UTR00201.ct")).toBeVisible();
	await expect(names(page)).not.toHaveCount(0);
	expect(await names(page).count()).toBeLessThan(400);
	// The keyboard goes through all of them.
	await row(page, "UTR00200.ct").focus();
	await page.keyboard.press("ArrowDown");
	await expect(row(page, "UTR00201.ct")).toBeFocused();
	await page.keyboard.type("utr07312");
	await expect(row(page, "UTR07312.ct")).toBeFocused();
	await expect(row(page, "UTR07312.ct")).toBeInViewport({ ratio: 1 });
	await expect(row(page, "UTR07312.ct")).toHaveAccessibleDescription(
		"7,312 of 12,000 in folds",
	);
	await page.keyboard.press("ArrowUp");
	await expect(row(page, "UTR07311.ct")).toBeFocused();
	// The last of them leads to the rest, and that to what stands after the folder.
	await page.keyboard.press("End");
	await expect(row(page, "README.md")).toBeFocused();
	await expect(row(page, "README.md")).toBeInViewport({ ratio: 1 });
	await expect(row(page, "1,800 more")).toBeVisible();
	// A change reads again what was there, and no less.
	await page.keyboard.type("utr10100");
	await files(page, "writes", "results/folds/UTR10100.ct");
	await expect(row(page, "UTR10100.ct")).toHaveAccessibleName(
		"UTR10100.ct, changed outside Studio",
	);
	await page.keyboard.press("End");
	await expect(row(page, "1,800 more")).toBeVisible();
	await row(page, "1,800 more").click();
	await expect(row(page, "1,800 more")).toHaveCount(0);
	// From the last back to the folder that all of them are in.
	await page.keyboard.press("End");
	await page.keyboard.type("utr12");
	await expect(row(page, "UTR12000.ct")).toBeFocused();
	await page.keyboard.press("ArrowLeft");
	await expect(row(page, "folds")).toBeFocused();
	await expect(row(page, "folds")).toBeInViewport({ ratio: 1 });
});

test("the wheel goes through thousands of files without a hole", async ({
	page,
}) => {
	await opens(page, "many");
	await row(page, "results").click();
	await row(page, "folds").click();
	await row(page, "11,800 more").click();
	await expect(row(page, "UTR00201.ct")).toBeVisible();
	const body = page.locator("[data-region=sidebar] [data-region-body]");
	for (const top of [9_000, 120_000, 300_000, 45_000]) {
		await body.evaluate((el, top) => {
			el.scrollTop = top;
		}, top);
		// From its top to its foot there is a row everywhere, each of them the next.
		await expect
			.poll(() =>
				body.evaluate((el) => {
					const { left, top, height, width } = el.getBoundingClientRect();
					const seen = [];
					for (let y = top + 16; y < top + height - 16; y += 32)
						seen.push(
							document
								.elementFromPoint(left + width / 2, y)
								?.closest("li")
								?.querySelector("[data-name]")?.textContent ?? "a hole",
						);
					const numbers = seen.map((name) => Number(name.slice(3, 8)));
					return numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1);
				}),
			)
			.toBe(true);
	}
});

test.describe("with the keyboard", () => {
	test("the arrows go into a folder and out of it, and letters to a name", async ({
		page,
	}) => {
		await opens(page);
		await row(page, "data").focus();
		await page.keyboard.press("ArrowRight");
		await expect(row(page, "shape")).toBeVisible();
		await page.keyboard.press("ArrowRight");
		await expect(row(page, "shape")).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(row(page, "rep1.csv")).toBeVisible();
		await page.keyboard.press("ArrowRight");
		await expect(row(page, "rep1.csv")).toBeFocused();
		await page.keyboard.press("ArrowLeft");
		await expect(row(page, "shape")).toBeFocused();
		await page.keyboard.press("ArrowLeft");
		await expect(row(page, "rep1.csv")).toHaveCount(0);
		await page.keyboard.press("ArrowLeft");
		await expect(row(page, "data")).toBeFocused();
		await page.keyboard.type("mo");
		await expect(row(page, "models")).toBeFocused();
	});

	test("under forced colours the row with focus is told from the one in view", async ({
		page,
	}) => {
		await page.emulateMedia({ forcedColors: "active" });
		await opens(page);
		const frame = (name: string) =>
			row(page, name, "Results").evaluate((one) => {
				// What is in view has it around the row with its menu, and focus is the row's own.
				const widths = [one, one.closest("li") ?? one].map((at) => {
					const { outlineStyle, outlineWidth } = getComputedStyle(at);
					return outlineStyle === "none" ? 0 : Number.parseFloat(outlineWidth);
				});
				return Math.max(...widths);
			});
		await row(page, "rep1.csv", "Results").click();
		await row(page, "rep1.csv", "Results").focus();
		await page.keyboard.press("ArrowDown");
		await expect(row(page, "reviewer 2.md", "Results")).toBeFocused();
		const [inView, focused] = [
			await frame("rep1.csv"),
			await frame("reviewer 2.md"),
		];
		expect(inView).toBeGreaterThan(0);
		expect(focused).toBeGreaterThan(inView);
		await page.keyboard.press("ArrowUp");
		await expect.poll(() => frame("rep1.csv")).toBeGreaterThan(focused);
	});

	test("Enter opens a file, and goes to it", async ({ page }) => {
		await opens(page);
		await row(page, "README.md").focus();
		await page.keyboard.press("Enter");
		await expect(page.getByRole("tab", { name: "README.md" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect
			.poll(() =>
				page.evaluate(() =>
					document.activeElement
						?.closest("[data-region]")
						?.getAttribute("data-region"),
				),
			)
			.toBe("canvas");
	});

	test("a blank belongs to the name that is typed", async ({ page }) => {
		await opens(page);
		await row(page, "analysis").focus();
		await page.keyboard.press("ArrowRight");
		await expect(row(page, "notes")).toBeVisible();
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowRight");
		await expect(row(page, "reviewer 2.md")).toBeVisible();
		await page.keyboard.type("reviewer 2");
		await expect(row(page, "reviewer 2.md")).toBeFocused();
		await expect(page.getByRole("tab", { name: "reviewer 2.md" })).toHaveCount(
			0,
		);
		// By itself it presses the row.
		await page.waitForTimeout(800);
		await page.keyboard.press(" ");
		await expect(
			page.getByRole("tab", { name: "reviewer 2.md" }),
		).toBeVisible();
	});

	test("how far in a row stands, and how much there is, is in its description", async ({
		page,
	}) => {
		await opens(page);
		await row(page, "data").click();
		await expect(row(page, "data")).toHaveAccessibleDescription("2 of 7");
		await expect(row(page, "shape")).toHaveAccessibleDescription(
			/^1 of \d+ in data$/,
		);
	});

	test("who is at a file that goes stays there, and then is at the next one", async ({
		page,
	}) => {
		await opens(page);
		await row(page, "figures").click();
		await row(page, "fig2_umap.png").focus();
		await files(page, "removes", "figures/fig2_umap.png");
		await expect(row(page, "fig2_umap.png")).toHaveAccessibleName(
			"fig2_umap.png, removed outside Studio",
		);
		await expect(row(page, "fig2_umap.png")).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(row(page, "fig2_umap.png")).toHaveCount(0);
		await expect(row(page, "fig2_umap_labelled.png")).toBeFocused();
	});
});

test("where the service is away, what is listed stays, and it is as it is once the service is back", async ({
	page,
}) => {
	await opens(page);
	await row(page, "figures").click();
	await expect(row(page, "fig10_controls.png")).toBeVisible();
	await page.evaluate(() => window.shellDev?.files?.away(true));
	// It is told once, without a press.
	const away = row(page, "Studio's service does not answer", "Data");
	await expect(away).toBeVisible();
	await expect(said(page)).toContainText("Studio's service does not answer");
	await row(page, "models").click();
	await expect(names(page, "Data")).toHaveCount(4);
	await files(
		page,
		"agentWrites",
		"figures/fig10_controls.png",
		"figures/a.svg",
	);
	await files(page, "removes", "figures/fig1_overview.svg");
	await files(page, "writes", "models/new.npy");
	await page.evaluate(() => window.shellDev?.files?.away(false));
	await away.click();
	await expect(row(page, "new.npy")).toBeVisible();
	await expect(away).toHaveCount(0);
	await expect(said(page)).toContainText("Studio's service answers again");
	// What happened meanwhile is found by what was there before, and nobody knows who it was.
	await expect(row(page, "fig10_controls.png")).toHaveAccessibleName(
		"fig10_controls.png, changed",
	);
	await expect(row(page, "fig10_controls.png", "Results")).toHaveAccessibleName(
		"fig10_controls.png, changed",
	);
	await expect(row(page, "a.svg")).toHaveAccessibleName("a.svg, new");
	await expect(row(page, "fig1_overview.svg")).toHaveAccessibleName(
		"fig1_overview.svg, removed",
	);
	await expect(row(page, "fig2_umap.png")).toHaveAccessibleName(
		"fig2_umap.png",
	);
	await files(page, "writes", "models/newer.npy");
	await expect(row(page, "newer.npy")).toHaveAccessibleName(
		"newer.npy, new outside Studio",
	);
});

test("what becomes of the project is told in one sentence, also of many files at once", async ({
	page,
}) => {
	await opens(page);
	await files(
		page,
		"agentWrites",
		"results/top_hits.csv",
		"figures/fig2_umap.png",
		"figures/fig7.svg",
	);
	// By the names that the results have.
	await expect(said(page)).toHaveText(
		"Top hits and Figure-2 changed, fig7.svg new, by an agent",
	);
	// What comes soon after waits, and is told together.
	await files(page, "writes", "environment.yml");
	await files(page, "agentWrites", "a.csv", "b.csv", "c.csv");
	await page.waitForTimeout(2500);
	await expect(said(page)).not.toContainText("c.csv");
	await expect(said(page)).not.toContainText("files");
});

test("with the keyboard alone the search says what it has found, and opens the first", async ({
	page,
}) => {
	await opens(page, "many");
	await page.keyboard.press("ControlOrMeta+k");
	const dialog = page.getByRole("dialog");
	const offered = dialog.getByRole("option");
	const heard = dialog.getByRole("status").last();
	await page.keyboard.type("shape");
	await expect(heard).toHaveText(/^[3-9] found: /);
	await page.keyboard.type(" rep2");
	// It was not the first of the ones before, and nobody has to choose it now.
	await expect(offered).toHaveCount(1);
	await expect(offered).toHaveAttribute("aria-selected", "true");
	await expect(heard).toHaveText("1 found: rep2.csv, data/shape");
	await page.keyboard.press("Enter");
	await expect(page.getByRole("tab", { name: "rep2.csv" })).toBeVisible();
	// The person is where it opened.
	await expect(page.locator("[data-region=canvas] :focus")).toHaveCount(1);
	await page.keyboard.press("ControlOrMeta+k");
	await page.keyboard.type("utr0");
	await expect(dialog.getByText(/^, ?20 of [\d,]+$/)).toBeVisible();
});

test("the row that somebody goes to while the service still looks stays chosen", async ({
	page,
}) => {
	await opens(page);
	await page.keyboard.press("ControlOrMeta+k");
	const dialog = page.getByRole("dialog");
	const chosen = dialog.locator('[role=option][aria-selected="true"]');
	await page.keyboard.type("shape");
	await expect(dialog.getByRole("option", { name: /^rep/ })).toHaveCount(2);
	await page.evaluate(() => window.shellDev?.files?.slowly(600));
	const asked = () =>
		page.evaluate(() => window.shellDev?.files?.asked.at(-1) ?? "");
	// Of the three that there were two have this too, and each moves up by one once the service has looked.
	await page.keyboard.type(" rep");
	await expect(chosen).toHaveText("rep1.csv, data/shape");
	await page.keyboard.press("ArrowDown");
	await expect(chosen).toHaveText("rep2.csv, data/shape");
	await expect.poll(asked).toBe("find shape rep");
	const values = () =>
		dialog
			.getByRole("option")
			.evaluateAll((all) => all.map((row) => row.getAttribute("data-value")));
	await expect
		.poll(values)
		.toEqual(["\u00000 data/shape/rep1.csv", "\u00001 data/shape/rep2.csv"]);
	await expect(dialog.getByRole("status").last()).toHaveText(
		"2 found: rep2.csv, data/shape",
	);
	await expect(chosen).toHaveText("rep2.csv, data/shape");
});

test("a search that failed is tried again by itself", async ({ page }) => {
	await opens(page);
	await page.evaluate(() => window.shellDev?.files?.away(true));
	await page.keyboard.press("ControlOrMeta+k");
	const dialog = page.getByRole("dialog");
	await page.keyboard.type("shape rep2");
	await expect(
		dialog.getByText("Studio's service does not answer"),
	).toBeVisible();
	await page.evaluate(() => window.shellDev?.files?.away(false));
	await expect(dialog.getByRole("option")).toHaveText(["rep2.csv, data/shape"]);
	await expect(dialog.getByRole("option")).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expect(
		dialog.getByText("Studio's service does not answer"),
	).toHaveCount(0);
	// What is missing may be in the part that was not looked through.
	await page.evaluate(() => window.shellDev?.files?.partly(true));
	await page.keyboard.type(".");
	await expect(
		dialog.getByText("Not every folder was looked through"),
	).toBeVisible();
	await expect(dialog.getByRole("option")).toHaveCount(1);
});

test("what nobody can find in the list is not told of: a hidden file", async ({
	page,
}) => {
	await opens(page);
	await files(page, "agentWrites", "analysis/.cache/x", "data/shape/rep3.csv");
	await expect(row(page, "data")).toHaveAccessibleName("data, 1 changed");
	await expect(row(page, "analysis")).toHaveAccessibleName("analysis");
	await files(page, "agentRemoves", ".gitignore", "README.md");
	await expect(row(page, "README.md")).toHaveAccessibleName(/removed/);
	await expect(row(page, ".gitignore")).toHaveCount(0);
});

test("files that are made again are listed, and not as removed", async ({
	page,
}) => {
	await opens(page, "many");
	await row(page, "results").click();
	await row(page, "folds").click();
	await expect(row(page, "UTR00001.ct")).toBeVisible();
	const some = Array.from(
		{ length: 150 },
		(_, i) => `results/folds/UTR${String(i + 150).padStart(5, "0")}.ct`,
	);
	await files(page, "agentRemoves", ...some);
	await expect(row(page, "150 files")).toBeVisible();
	await files(page, "agentWrites", ...some);
	await expect(section(page, "Files").getByText("removed")).toHaveCount(0);
});

test("files that are made again without a name are not called removed, and the inspector has them", async ({
	page,
}) => {
	await opens(page, "many");
	await row(page, "results").click();
	await row(page, "folds").click();
	await expect(row(page, "UTR00001.ct")).toBeVisible();
	const two = ["results/folds/UTR11900.ct", "results/folds/UTR11901.ct"];
	await files(page, "agentRemoves", ...two);
	for (const name of ["UTR11900.ct", "UTR11901.ct"])
		await expect(row(page, name)).toHaveAccessibleName(
			`${name}, removed by an agent`,
		);
	// A change names 200 files at most, and these two come last.
	const first = Array.from(
		{ length: 220 },
		(_, i) => `results/folds/UTR${String(i + 1).padStart(5, "0")}.ct`,
	);
	await files(page, "agentWrites", ...first, ...two);
	await expect(section(page, "Files").getByText("removed")).toHaveCount(0);
	await page.keyboard.press("ControlOrMeta+k");
	await page.getByRole("combobox").fill("UTR11900");
	await expect(page.getByRole("option")).toHaveCount(1);
	await page.keyboard.press("Enter");
	await page.keyboard.press("ControlOrMeta+i");
	const inspector = page.locator("[data-region=inspector]");
	await expect(inspector).toContainText("2.7 KB");
	await files(page, "agentWrites", "README.md");
	await expect(row(page, "README.md")).toHaveAccessibleName(
		"README.md, changed by an agent",
	);
	await expect(inspector).not.toContainText("not there any more");
});

test("a changed file that went while nothing was heard is called removed, and is counted until it is pressed", async ({
	page,
}) => {
	await opens(page);
	await row(page, "analysis").click();
	await files(page, "agentWrites", "analysis/umap.py", "analysis/new.py");
	await expect(row(page, "new.py")).toHaveAccessibleName(
		"new.py, new by an agent",
	);
	await page.evaluate(() => window.shellDev?.files?.away(true));
	await files(page, "agentRemoves", "analysis/umap.py", "analysis/new.py");
	await page.evaluate(() => window.shellDev?.files?.away(false));
	await expect(row(page, "umap.py")).toHaveAccessibleName("umap.py, removed");
	await expect(row(page, "new.py")).toHaveCount(0);
	await row(page, "analysis").click();
	await expect(row(page, "analysis")).toHaveAccessibleName(
		"analysis, 1 changed",
	);
	await row(page, "analysis").click();
	await row(page, "umap.py").click();
	await expect(row(page, "umap.py")).toHaveCount(0);
	await row(page, "analysis").click();
	await expect(row(page, "analysis")).toHaveAccessibleName("analysis");
});

test("an outage is told once, and not in each folder that is open", async ({
	page,
}) => {
	await opens(page);
	for (const name of ["data", "figures", "models"])
		await row(page, name).click();
	await expect(row(page, "training.log")).toBeVisible();
	await page.evaluate(() => window.shellDev?.files?.away(true));
	const sentence = page
		.locator("[data-region=sidebar] [data-sidebar-row]")
		.filter({ hasText: "Studio's service does not answer" });
	await expect(sentence).toHaveCount(1);
	// Of a folder that nothing is known of it is told there too.
	await row(page, "analysis").click();
	await expect(sentence).toHaveCount(2);
});

for (const [where, over] of [
	["in the project", "results"],
	["outside of it", "/disk/ada/scratch"],
])
	test(`results of one name ${where} are told apart, and each goes into the message`, async ({
		page,
	}) => {
		await opens(page);
		for (const n of [1, 2, 3])
			await page.evaluate(
				(path) => window.shellDev?.files?.registers(path),
				`${over}/run${n}/metrics.json`,
			);
		const box = page.locator("[data-region=agent]").getByRole("textbox");
		for (const n of [2, 1, 3]) {
			await row(page, `run${n}/metrics.json`, "Results").click({
				button: "right",
			});
			await page.getByRole("menuitem", { name: "Add to message" }).click();
			await expect(box).toHaveValue(new RegExp(`@run${n}/metrics\\.json $`));
		}
		await page.keyboard.press("Enter");
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						new Set(window.shellDev?.referred()?.map(({ id }) => id)).size ?? 0,
				),
			)
			.toBe(3);
		await page.keyboard.press("ControlOrMeta+k");
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("combobox").fill("metrics");
		await expect(
			dialog.getByRole("group", { name: "Results" }).getByRole("option"),
		).toHaveText([3, 2, 1].map((n) => `run${n}/metrics.json`));
	});

test("nothing is found by an address that nobody sees", async ({ page }) => {
	await opens(page);
	await page.keyboard.press("ControlOrMeta+k");
	const dialog = page.getByRole("dialog");
	for (const words of ["isd", "artifact", "7f0a"]) {
		await dialog.getByRole("combobox").fill(words);
		await expect(dialog.getByText("Nothing matches.")).toBeVisible();
	}
});

test("a capital and a low line belong to the name that is typed", async ({
	page,
}) => {
	await opens(page);
	await files(page, "agentWrites", "zfirst.txt", "z_first.txt", "z_Second.txt");
	await expect(row(page, "z_Second.txt")).toBeVisible();
	await row(page, "models").focus();
	for (const key of ["z", "Shift+Minus", "Shift+KeyS"])
		await page.keyboard.press(key);
	await expect(row(page, "z_Second.txt")).toBeFocused();
});

test("what is in view has no word, and what somebody comes to by its tab has none any more", async ({
	page,
}) => {
	await opens(page);
	await row(page, "README.md").click();
	await row(page, "environment.yml").click();
	await files(page, "agentWrites", "README.md", "environment.yml", "a.csv");
	await expect(row(page, "a.csv")).toHaveAccessibleName(
		"a.csv, new by an agent",
	);
	await expect(row(page, "environment.yml")).toHaveAccessibleName(
		"environment.yml, in view",
	);
	await expect(row(page, "README.md")).toHaveAccessibleName(
		"README.md, changed by an agent",
	);
	await page.getByRole("tab", { name: "README.md" }).click();
	await expect(row(page, "README.md")).toHaveAccessibleName(
		"README.md, in view",
	);
	await expect(row(page, "environment.yml")).toHaveAccessibleName(
		"environment.yml",
	);
	// That it is gone is said, also where it is in front.
	await files(page, "agentRemoves", "README.md");
	await expect(row(page, "README.md")).toHaveAccessibleName(/removed/);
});

test("a folder that is folded does not count what is in view, nor what somebody has come to by its tab", async ({
	page,
}) => {
	await opens(page);
	await row(page, "analysis").click();
	await row(page, "umap.py").click();
	await row(page, "analysis").click();
	await files(page, "agentWrites", "analysis/umap.py", "a.csv");
	await expect(row(page, "a.csv")).toContainText("new");
	await expect(row(page, "analysis")).toHaveAccessibleName("analysis");
	// Once it is left and written again it counts, until it is in front.
	await row(page, "README.md").click();
	await expect(row(page, "analysis")).toHaveAccessibleName("analysis");
	await files(page, "agentWrites", "analysis/umap.py");
	await expect(row(page, "analysis")).toHaveAccessibleName(
		"analysis, 1 changed",
	);
	await page.getByRole("tab", { name: "umap.py" }).click();
	await expect(row(page, "analysis")).toHaveAccessibleName("analysis");
	await files(page, "agentRemoves", "analysis/umap.py");
	await expect(row(page, "analysis")).toHaveAccessibleName(
		"analysis, 1 changed",
	);
});

test("an earlier version in front is not the file, whose change is counted", async ({
	page,
}) => {
	await opens(page);
	await row(page, "figures").click();
	await row(page, "fig2_umap.png").click();
	await page.keyboard.press("ControlOrMeta+i");
	await page
		.locator("[data-region=inspector]")
		.getByRole("button", { name: /^You, 3 h ago/ })
		.click();
	await expect(page.getByRole("tab", { selected: true })).toContainText("·");
	await files(page, "agentWrites", "figures/fig2_umap.png");
	await expect(row(page, "fig2_umap.png")).toHaveAccessibleName(
		"fig2_umap.png, changed by an agent",
	);
	await row(page, "figures").click();
	await expect(row(page, "figures")).toHaveAccessibleName("figures, 1 changed");
});

test("what is new and somebody has come to by its tab is missed when it goes", async ({
	page,
}) => {
	await opens(page);
	await row(page, "environment.yml").click();
	await row(page, "README.md").click();
	// It goes and comes again, so that it is new and has a tab.
	await files(page, "agentRemoves", "environment.yml");
	await expect(row(page, "environment.yml")).toHaveAccessibleName(/removed/);
	await row(page, "environment.yml").click();
	await expect(row(page, "environment.yml")).toHaveCount(0);
	await files(page, "agentWrites", "environment.yml");
	await expect(row(page, "environment.yml")).toHaveAccessibleName(/new/);
	await page.getByRole("tab", { name: "environment.yml" }).click();
	await expect(row(page, "environment.yml")).toHaveAccessibleName(
		"environment.yml, in view",
	);
	await files(page, "agentRemoves", "environment.yml");
	await expect(row(page, "environment.yml")).toHaveAccessibleName(
		"environment.yml, removed by an agent",
	);
});

test("what goes into the message replaces nothing, and stands where it was let go in the words", async ({
	page,
}) => {
	await opens(page);
	const box = page.locator("[data-region=agent]").getByRole("textbox");
	await box.fill("Compare these with the others");
	await box.press("ControlOrMeta+a");
	await row(page, "tRNA controls", "Data").click({ button: "right" });
	await page.getByRole("menuitem", { name: "Add to message" }).click();
	await expect(box).toHaveValue(
		"Compare these with the others @tRNA controls ",
	);
	await box.fill("Compare  with the others");
	await box.press("End");
	// The gap behind the first word: as far in as that is wide.
	const into = await box.evaluate((el) => {
		const pen = document.createElement("canvas").getContext("2d");
		const { font, paddingLeft } = getComputedStyle(el);
		if (!pen) return 0;
		pen.font = font;
		return Number.parseFloat(paddingLeft) + pen.measureText("Compare ").width;
	});
	await row(page, "UTR library", "Data").dragTo(box, {
		targetPosition: { x: into, y: 14 },
	});
	await expect(box).toHaveValue("Compare @UTR library with the others");
});

test("a link is listed, and says why it does not open", async ({ page }) => {
	await opens(page);
	await page.evaluate(() => window.shellDev?.files?.links("elsewhere.csv"));
	const link = row(page, "elsewhere.csv");
	await expect(link).toBeVisible();
	await link.hover();
	await expect(page.getByRole("tooltip")).toContainText(
		"A link: Studio opens only what is in the project itself",
	);
	const before = await page.getByRole("tab").count();
	await link.click({ force: true });
	await link.press("Enter");
	await page.waitForTimeout(200);
	expect(await page.getByRole("tab").count()).toBe(before);
});

test("a long name is cut between its letters, also where one is made of several signs", async ({
	page,
}) => {
	await opens(page);
	const name = "replicate_of_the_scientist_\u{1f469}\u200d\u{1f52c}ab.csv";
	await files(page, "agentWrites", name);
	const whole = row(page, name);
	await expect(whole).toBeVisible();
	const parts = await whole.evaluate((at) => {
		const walker = document.createTreeWalker(at, NodeFilter.SHOW_TEXT);
		const all: string[] = [];
		while (walker.nextNode()) all.push(walker.currentNode.textContent ?? "");
		return all;
	});
	const lone = /[\ud800-\udbff\u200d]$|^[\udc00-\udfff\u200d]/;
	expect(parts.filter((part) => lone.test(part))).toEqual([]);
	expect(parts.join("")).toContain(name);
});

test("whoever opens something else is not thrown to the row of what they found before", async ({
	page,
}) => {
	await opens(page, "many");
	await page.keyboard.press("ControlOrMeta+k");
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("combobox").fill("UTR09000");
	await dialog.getByRole("option", { name: /UTR09000/ }).click();
	await expect(page.getByRole("tab", { name: "UTR09000.ct" })).toBeVisible();
	// Its folder goes on behind what was read of it, and the inspector knows it all the same.
	await page.keyboard.press("ControlOrMeta+i");
	await expect(
		page.locator("[data-region=inspector]").getByText(/2\.\d KB/),
	).toBeVisible();
	await row(page, "README.md").click();
	await page.getByRole("button", { name: /more$/ }).last().click();
	await page.waitForTimeout(500);
	await expect(row(page, "UTR09000.ct")).not.toBeInViewport();
});

test("results of long folders with one name are told apart by the ends of these", async ({
	page,
}) => {
	await opens(page);
	for (const rate of ["1e-3", "1e-4"])
		await page.evaluate(
			(rate) =>
				window.shellDev?.files?.registers(
					`results/sweep_of_all_learning_rates_lr${rate}/metrics.json`,
				),
			rate,
		);
	for (const rate of ["1e-3", "1e-4"]) {
		const end = section(page, "Results").getByText(`${rate}/metrics.json`, {
			exact: true,
		});
		await expect(end).toBeVisible();
		// All of it is there, and only what is before it is cut.
		expect(
			await end.evaluate((at) => at.scrollWidth - at.clientWidth),
		).toBeLessThanOrEqual(0);
	}
});

test("a path that is longer than the service takes finds its file", async ({
	page,
}) => {
	await opens(page);
	const path = `results/${"model=evo,lr=1e-3/".repeat(12)}metrics.json`;
	await files(page, "writes", path);
	await page.keyboard.press("ControlOrMeta+k");
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("combobox").fill(`/projects/utr-study/${path}`);
	await expect(dialog.getByRole("option")).toHaveText([/^metrics\.json/]);
	// And not one that only ends like it.
	await files(page, "writes", path.replace("/", "/sweep_B/"));
	await files(page, "writes", path.replace("/", "/sweep_A/"));
	await dialog
		.getByRole("combobox")
		.fill(`/projects/utr-study/${path.replace("/", "/sweep_B/")}`);
	await expect(dialog.getByRole("option")).toHaveText([/sweep_B/]);
	await page.keyboard.press("Enter");
	await expect(
		page.getByRole("tab", { name: "metrics.json", selected: true }),
	).toBeVisible();
	await page.keyboard.press("ControlOrMeta+i");
	await expect(page.locator("[data-region=inspector]")).toContainText(
		"results/sweep_B/",
	);
});

test("a result in view has no word either, unless it was removed", async ({
	page,
}) => {
	await opens(page);
	await row(page, "rep1.csv", "Results").click();
	await files(page, "agentWrites", "data/shape/rep1.csv", "a.csv");
	await expect(row(page, "a.csv")).toBeVisible();
	await expect(row(page, "rep1.csv", "Results")).toHaveAccessibleName(
		"rep1.csv, in view",
	);
	await files(page, "agentRemoves", "data/shape/rep1.csv");
	await expect(row(page, "rep1.csv", "Results")).toHaveAccessibleName(
		"rep1.csv, removed by an agent, in view",
	);
});
