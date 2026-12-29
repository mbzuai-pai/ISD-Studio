// A record with the files of its structures, as Studio answers about them: what stands where while they are read, where one cannot be,
// and what a person is told of them (docs/design/workspace-interaction.md, section 13, "Files").
import { expect, type Locator, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";

test.use({ baseURL: DEV, reducedMotion: "reduce" });

const opens = (page: Page, cases: string, more = "") =>
	page.goto(`/?structure&files=${cases}${more}`);
const flat = (page: Page) =>
	page.getByRole("region", { name: "Secondary structure" });
const solid = (page: Page) =>
	page.getByRole("region", { name: "3D model", exact: true });
const drawing = (page: Page) =>
	page.getByRole("application", { name: /secondary structure/ });
const model = (page: Page) =>
	page.getByRole("application", { name: /3D model/ });
const readout = (page: Page) => page.locator("[data-slot=readout]");
const selection = (page: Page) => page.locator("[data-slot=selection]");
const heard = (page: Page) => page.locator("[data-slot=announcer]");
const about = (page: Page) => page.getByRole("dialog", { name: "Files" });
/** The button that tells which files these are. */
const files = (page: Page) => page.locator("[data-slot=files]");

test("a drawing and a model of the files are linked, and it is told what is in them", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(drawing(page)).toBeVisible();
	await expect(model(page)).toBeVisible();
	await expect(readout(page)).toHaveText("5 base pairs in 1 stem");
	await model(page).focus();
	await page.keyboard.press("n");
	await page.keyboard.press("s");
	await expect(selection(page)).toHaveText(
		"Hairpin loop 1 of HP-001: 6–9, 4 nt",
	);
	await expect(readout(page)).toContainText("Hairpin loop 1");
	// As many are counted as whoever opens it finds.
	const button = files(page);
	await expect(button).toHaveAccessibleName(
		"hairpin.dbn and hairpin.pdb · 5 notes",
	);
	await expect(button.locator(".text-warning")).toHaveCount(0);
	await button.click();
	await expect(about(page)).toContainText(
		"The file has 2 entries, and only the first is shown.",
	);
	await expect(
		about(page).getByRole("region", { name: "hairpin.pdb" }),
	).toContainText("Chains A and B are HP-001. Chain P: protein, 6 residues.");
	await expect(about(page)).toContainText(
		"Studio matched chains A and B to HP-001 by comparing the sequences. Nobody has checked this yet.",
	);
	await expect(about(page).getByRole("listitem")).toHaveCount(5);
	await page.keyboard.press("Escape");
	await expect(button).toBeFocused();
});

test("while a file is read its place says so, and the other view can be used", async ({
	page,
}) => {
	// It stands still, or a slow machine would have read the file before anybody looks.
	await page.clock.install({ time: 0 });
	await page.clock.pauseAt(1000);
	await opens(page, "slow");
	await expect(flat(page)).toBeVisible();
	await expect(page.getByText("Reading hairpin.dbn…")).toHaveCount(0);
	await page.clock.runFor(400);
	await expect(flat(page)).toContainText("Reading hairpin.dbn…");
	await expect(solid(page)).toContainText("Reading hairpin.pdb…");
	// There is nothing yet that could be selected or gone to.
	await expect(page.getByRole("button", { name: "Go to…" })).toHaveCount(0);
	// A file that is not read yet is not one of which nothing has to be known.
	await files(page).click();
	await expect(about(page).getByText("Being read…")).toHaveCount(2);
	await expect(about(page)).not.toContainText("Nothing to note");
	await page.keyboard.press("Escape");
	await page.clock.runFor(2000);
	await expect(drawing(page)).toBeVisible();
	await drawing(page).focus();
	await page.keyboard.press("s");
	await expect(selection(page)).toHaveText(
		"Stem 1 of HP-001: 1–5 and 10–14, 5 pairs",
	);
	await expect(solid(page)).not.toContainText("can take a minute");
	await page.clock.runFor(8000);
	await expect(solid(page)).toContainText("A large file can take a minute.");
	await page.clock.runFor(4000);
	await expect(model(page)).toBeVisible();
	// What was selected meanwhile stays, and so does the place of the keyboard.
	await expect(selection(page)).toHaveText(
		"Stem 1 of HP-001: 1–5 and 10–14, 5 pairs",
	);
	await expect(drawing(page)).toBeFocused();
	await page.clock.runFor(1000);
	await expect(heard(page)).toContainText("hairpin.pdb is shown");
});

test("a file that is not read says why, and is read again without losing the place", async ({
	page,
}) => {
	await opens(page, "once");
	await expect(solid(page)).toContainText("hairpin.pdb was not read");
	await expect(solid(page)).toContainText(
		"The file is missing or cannot be read.",
	);
	await expect(heard(page)).toContainText(
		"hairpin.pdb: The file is missing or cannot be read.",
	);
	await expect(drawing(page)).toBeVisible();
	await page.getByRole("button", { name: "Read it again" }).focus();
	await page.keyboard.press("Enter");
	await expect(model(page)).toBeFocused();
	await expect(heard(page)).toContainText("hairpin.pdb is shown");
	// And where it fails again the person is on the button again.
	await opens(page, "missing3d");
	const again = page.getByRole("button", { name: "Read it again" });
	await expect(solid(page)).not.toContainText("Tried");
	await again.focus();
	await page.keyboard.press("Enter");
	await expect(solid(page)).toBeFocused();
	await expect(again).toBeFocused();
	// It says that something was done, though nothing has changed.
	await expect(solid(page)).toContainText("hairpin.pdb was still not read");
	await expect(solid(page)).toContainText("Tried 2 times");
	await expect(heard(page)).toContainText(
		"hairpin.pdb was still not read, tried 2 times. The file is missing or cannot be read.",
	);
	// What is wrong is counted with the notes, or the button would say that there is less to know.
	const button = files(page);
	await expect(button).toHaveAccessibleName(
		"hairpin.dbn and hairpin.pdb · 2 notes (something to check)",
	);
	await button.click();
	await expect(about(page)).toContainText(
		"The file is missing or cannot be read.",
	);
	await page.keyboard.press("Escape");
	await expect(button).toBeFocused();
	// Whoever goes elsewhere meanwhile stays there.
	await again.focus();
	await page.keyboard.press("Enter");
	await drawing(page).focus();
	await expect(again).toBeVisible();
	await expect(drawing(page)).toBeFocused();
	await expect(solid(page)).toContainText("Tried 3 times");
	// Another file, or another version of this one, has not been tried before.
	await page.evaluate(() => {
		history.pushState(null, "", "/?structure&files=broken");
		dispatchEvent(new PopStateEvent("popstate"));
	});
	await expect(solid(page)).toContainText("hairpin.pdb was not read");
	await expect(solid(page)).toContainText("Line 212");
	await expect(solid(page)).not.toContainText("Tried");
});

test("a secondary structure of another sequence is not drawn, and the model is shown without pairs", async ({
	page,
}) => {
	await opens(page, "differs");
	await expect(flat(page)).toContainText("hairpin.dbn is not drawn");
	// To read the same file again would help nobody.
	await expect(flat(page)).toContainText(
		"Once the file is corrected, it can be read again.",
	);
	await expect(flat(page)).toContainText(
		"1 base differs from HP-001: C5 is A in the file.",
	);
	await expect(model(page)).toBeVisible();
	// There is a file of its pairs: nobody is told that none are known.
	await expect(readout(page)).toHaveText("hairpin.dbn is not drawn");
	await model(page).focus();
	await page.keyboard.press("s");
	await expect(readout(page)).toHaveText(
		"hairpin.dbn is not drawn, so nothing is paired",
	);
	await expect(page.locator("main")).not.toContainText(/pairs? (is|are) close/);
	await page.getByRole("button", { name: "Shown as: Ribbon" }).click();
	await page.getByRole("menuitemradio", { name: "Table" }).click();
	await expect(page.locator("[data-slot=table-note]")).toContainText(
		"hairpin.dbn is not drawn, so no partners are told",
	);
	await opens(page, "missing2d");
	await expect(readout(page)).toHaveText("hairpin.dbn was not read");
	// The model stands there all the time: what a person has selected in it stays when the file is read again.
	await model(page).focus();
	await page.keyboard.press("Home");
	await page.keyboard.press("Shift+ArrowRight");
	await page.getByRole("button", { name: "Read it again" }).click();
	await expect(flat(page)).toContainText("Tried 2 times");
	await expect(selection(page)).toHaveText("2 nt of HP-001 (1–2)");
});

test("the field of Go to is found again from the views, and gives way to them", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("s");
	const stem = "Stem 1 of HP-001: 1–5 and 10–14, 5 pairs";
	await expect(selection(page)).toHaveText(stem);
	const field = page.getByRole("textbox", { name: /Go to/ });
	await page.keyboard.press("g");
	await expect(field).toBeFocused();
	await field.fill("BNZ");
	// Whoever goes back to a view with the field open is not left without both.
	await drawing(page).focus();
	await page.keyboard.press("g");
	await expect(field).toBeFocused();
	expect(
		await field.evaluate((at: HTMLInputElement) => [
			at.selectionStart,
			at.selectionEnd,
		]),
	).toEqual([0, 3]);
	// Escape closes what opened last, and only that.
	await model(page).focus();
	await page.keyboard.press("Escape");
	await expect(field).toHaveCount(0);
	await expect(model(page)).toBeFocused();
	await expect(selection(page)).toHaveText(stem);
	await page.keyboard.press("Escape");
	await expect(selection(page)).not.toHaveText(stem);
	// Whoever clicks a base meanwhile has gone there: the bar tells of it, and the field is not in its way.
	await drawing(page).focus();
	await page.keyboard.press("Home");
	const ring = await drawing(page)
		.locator("[data-slot=drawing-cursor]")
		.boundingBox();
	await page.keyboard.press("g");
	await expect(field).toBeFocused();
	if (!ring) throw new Error("no cursor");
	await page.mouse.click(ring.x + ring.width / 2, ring.y + ring.height / 2);
	await expect(selection(page)).toHaveText("1 nt of HP-001 (1)");
	await expect(field).toHaveCount(0);
});

test("without a secondary structure nothing is said of pairs", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
	await opens(page, "no2d");
	await expect(model(page)).toBeVisible();
	await expect(page.getByRole("button", { name: "2D" })).toHaveCount(0);
	await model(page).focus();
	await page.keyboard.press("End");
	await expect(readout(page)).toHaveText("C14 · 114 in chains A and B");
	for (const key of ["s", "n", "ArrowUp"]) {
		await page.keyboard.press(key);
		await expect(readout(page)).toHaveText(
			"No secondary structure is known, so nothing is paired",
		);
		await page.keyboard.press("Home");
	}
	await page.keyboard.press("Shift+ArrowRight");
	await expect(selection(page)).toHaveText("2 nt of HP-001 (1–2)");
	await page.getByRole("button", { name: "Copy" }).click();
	const copies = page.getByRole("menuitem");
	await expect(copies.filter({ hasText: "dot-bracket" })).toHaveCount(0);
	await copies.filter({ hasText: "Table" }).click();
	// Of which file it is stands in every row.
	expect((await clipboard()).split("\n")[0]).toMatch(
		/^Position\tBase\tFile\tNumber/,
	);
	expect((await clipboard()).split("\n")[1]).toMatch(/^1\tG\thairpin\.pdb\t/);
	await page.getByRole("button", { name: "Shown as: Ribbon" }).click();
	await page.getByRole("menuitemradio", { name: "Table" }).click();
	await expect(page.locator("[data-slot=model-table]")).toBeFocused();
	const heads = page.getByRole("columnheader");
	await expect(heads.filter({ hasText: "Position" })).toBeVisible();
	await expect(heads.filter({ hasText: "Partner" })).toHaveCount(0);
	// What touches a base has the room.
	await page.setViewportSize({ width: 700, height: 600 });
	await expect(heads.filter({ hasText: "Within 4 Å" })).toBeVisible();
	await page.keyboard.press("?");
	const keys = page.getByRole("dialog", { name: "Keys" });
	await expect(keys).toContainText("The base before, the base after");
	await expect(keys).not.toContainText("stem or loop");
	await expect(keys).not.toContainText("paired");
});

test("what has to be checked has a sign on the button, and comes first", async ({
	page,
}) => {
	await opens(page, "doubts,gone,notes");
	const button = files(page);
	await expect(button).toHaveAccessibleName(
		"hairpin.dbn and hairpin.pdb · 13 notes · another version (something to check)",
	);
	await expect(button.locator(".text-warning")).toHaveCount(1);
	await button.click();
	const notes = about(page)
		.getByRole("region", { name: "hairpin.pdb" })
		.getByRole("listitem");
	await expect(notes).toHaveText([
		"This is hairpin.pdb as it is now. The version that was asked for is gone.",
		"Part of chain A fits HP-001 in more than one way, so that part is not matched.",
		"Chain A: 2 bases differ from HP-001: G2 is A in the file and C3 is AShow",
		"Not matched in chain A: 12–14 (112–114 in the file)Show",
		"Not in chain A: 7–8 (107–108 in the file)Show",
		"The file has 20 models, and only the first is shown.",
		"The file has no list of the residues that are missing.",
		"The file has more than one location or name for A:105, A:106 and 3 more residues. Of each, the one with the highest mean occupancy is shown, or the first of equals.",
		"All 26 nucleotides lack atoms, such as O6, N2 and C2'. The ribbon is drawn as if they were there.",
		"2 of 5 pairs in chain A: base centres 5.9 Å apart, 3 have a base that is not matched · hydrogen bonds not checked",
		"All 5 pairs in chain B: base centres 5.9 Å apart · hydrogen bonds not checked",
		"Studio matched chains A and B to HP-001 by comparing the sequences. Nobody has checked this yet.",
	]);
	await expect(notes.getByLabel("Check this")).toHaveCount(4);
	// Each leads to its bases, in the views and with the keyboard.
	await notes.getByRole("button", { name: /^Chain A: 2 bases/ }).click();
	await expect(about(page)).toHaveCount(0);
	await expect(selection(page)).toHaveText("2 nt of HP-001 (2–3)");
	await expect(page.locator("[data-slot=copies]")).toHaveText(
		"in chain A, also in chain B",
	);
	await expect(drawing(page)).toBeFocused();
	await model(page).focus();
	await button.press("Enter");
	await notes.getByRole("button", { name: /^Not matched/ }).press("Enter");
	// With what the file has there, which is not matched: that is what the note tells of, and not the other chain.
	await expect(selection(page)).toHaveText(
		"112–114 of chain A and 3 nt of HP-001 (12–14)",
	);
	await expect(page.locator("[data-slot=copies]")).toHaveText(
		"measured in chain A",
	);
	await page.keyboard.press("ArrowLeft");
	await expect(readout(page)).toContainText("U11");
	// Whoever only closes it is on the button again.
	await button.press("Enter");
	await page.keyboard.press("Escape");
	await expect(button).toBeFocused();
});

test("a model in which nothing is the record says so", async ({ page }) => {
	await opens(page, "nochains");
	// Without opening anything: who reads the drawing beside it would take them for the same.
	const note = page.locator("[data-slot=note]");
	await expect(note).toHaveText(
		"No chain of the file is HP-001, so nothing here is matched to its sequence",
	);
	await expect(note.locator(".text-warning")).toHaveCount(1);
	await files(page).click();
	await expect(about(page)).toContainText(
		"Nothing in the file is HP-001. Chain A: nucleic acid, 12 residues.",
	);
	await expect(about(page)).not.toContainText("Not in the model");
	await expect(about(page)).not.toContainText("Nobody has checked");
	await expect(about(page)).not.toContainText("Studio matched");
});

test("what a file has is not said to be unknown while the file is still read", async ({
	page,
}) => {
	await page.clock.install();
	await opens(page, "slow");
	await expect(flat(page)).toBeVisible();
	await page.clock.runFor(3000);
	await expect(drawing(page)).toBeVisible();
	await page.getByRole("button", { name: "Go to…" }).click();
	const field = page.getByRole("textbox", { name: "Go to" });
	await field.fill("BNZ");
	await field.press("Enter");
	await expect(
		page.getByRole("status").filter({ hasText: "that name" }),
	).toHaveText(
		"Nothing here has that name yet: hairpin.pdb is still being read",
	);
});

test("nobody is told how to measure where there is no model to measure in", async ({
	page,
}) => {
	for (const cases of ["ok", "missing3d", "nochains"]) {
		await opens(page, cases);
		await drawing(page).focus();
		await page.keyboard.press("ArrowRight");
		const at = await drawing(page)
			.locator("[data-slot=drawing-cursor]")
			.boundingBox();
		if (!at) throw new Error("no cursor");
		await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
		await expect(selection(page)).toContainText("1 nt of HP-001");
		await expect(page.locator("[data-slot=hint]")).toHaveCount(
			cases === "ok" ? 1 : 0,
		);
	}
});

test("water is told of where somebody could take it for nothing", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	const goesTo = async (text: string) => {
		await model(page).focus();
		await page.keyboard.press("g");
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	};
	await goesTo("SOL 302");
	await expect(readout(page)).toContainText(
		"SOL 302 in chain B · within 4 Å in chain B: ",
	);
	await expect(
		page.getByRole("button", { name: /^Select \d nt within 4 Å$/ }),
	).toBeVisible();
	const note = page.locator("[data-slot=note]");
	await goesTo("B:101, B:114");
	await expect(selection(page)).toContainText("2 nt of HP-001");
	await expect(
		note.filter({ hasText: "Only water within 4 Å in chain B" }),
	).toHaveCount(1);
});

test("a base that is another one in the file is called so wherever it stands", async ({
	page,
}) => {
	await opens(page, "doubts");
	await expect(model(page)).toBeVisible();
	const g2 = model(page)
		.locator("..")
		.locator("[data-label]", { hasText: "G2 is A" });
	await expect(g2.first()).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("A:102");
	await page.keyboard.press("Enter");
	await expect(readout(page)).toContainText("A 102 instead of G in chain A");
	// What fits in more than one way may well be of the record.
	await page.keyboard.press("g");
	await page.keyboard.type("A:113");
	await page.keyboard.press("Enter");
	const isOpen = "C 113 in chain A · not matched to HP-001 · within 4 Å";
	await expect(readout(page)).toContainText(isOpen);
	await page.getByRole("button", { name: "Shown as: Ribbon" }).click();
	await page.getByRole("menuitemradio", { name: "Table" }).click();
	const row = (number: string) =>
		page.getByRole("row").filter({
			has: page.getByRole("gridcell", { name: number, exact: true }),
		});
	await expect(row("112").first()).toContainText("not matched to the record");
	// The row says it once to whoever hears it, and once to whoever sees it.
	await expect(
		row("112")
			.first()
			.locator("[aria-hidden]", { hasText: /^not matched$/ }),
	).toHaveCount(1);
	// Beside the drawing there is no column for what it touches.
	await expect(row("113").first()).toContainText(
		"not matched · within 4 Å: G2",
	);
	await expect(row("301").first()).toContainText("not in the record");
	await expect(row("102").first()).toContainText("A not G");
});

test("nothing is cut in a small window, also with a long reason", async ({
	page,
}) => {
	await page.setViewportSize({ width: 360, height: 420 });
	await opens(page, "broken,missing2d");
	await expect(flat(page)).toContainText("The file is missing");
	await page.getByRole("button", { name: "3D", exact: true }).click();
	const again = solid(page).getByRole("button", { name: "Read it again" });
	await expect(solid(page)).toContainText("Line 212");
	await expect(again).toBeInViewport({ ratio: 1 });
	const widths = await page.evaluate(() => [
		document.documentElement.scrollWidth,
		innerWidth,
	]);
	expect(widths[0]).toBeLessThanOrEqual(widths[1]);
});

test("the model is there while the drawing is read, and nothing of it is lost when that comes", async ({
	page,
}) => {
	await page.setViewportSize({ width: 480, height: 640 });
	await opens(page, "once2d");
	await expect(flat(page)).toContainText("hairpin.dbn was not read");
	await page.getByRole("button", { name: "3D", exact: true }).click();
	await expect(model(page)).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("Home");
	await page.keyboard.press("Shift+ArrowRight");
	const two = "2 nt of HP-001 (1–2)";
	await expect(selection(page)).toHaveText(two);
	await page.setViewportSize({ width: 1280, height: 720 });
	await page.clock.install({ time: 0 });
	const canvas = await model(page).elementHandle();
	await flat(page).getByRole("button", { name: "Read it again" }).click();
	await page.clock.runFor(400);
	await expect(flat(page)).toContainText("Reading hairpin.dbn…");
	await expect(selection(page)).toHaveText(two);
	// What is asked of the pairs meanwhile is not said to be unknown.
	await model(page).focus();
	await page.keyboard.press("n");
	await expect(readout(page)).toHaveText(
		"hairpin.dbn is still being read, so nothing is paired",
	);
	// In a small window the person stays in the view that they chose.
	await page.setViewportSize({ width: 480, height: 640 });
	await page.getByRole("button", { name: "3D", exact: true }).click();
	await model(page).focus();
	await page.clock.runFor(2000);
	await expect(heard(page)).toContainText("hairpin.dbn is shown");
	await expect(model(page)).toBeFocused();
	await expect(selection(page)).toHaveText(two);
	// It is the same view, and not one that looks like it.
	expect(await canvas?.evaluate((one) => one.isConnected)).toBe(true);
	await page.keyboard.press("s");
	await expect(selection(page)).toHaveText(
		"Stem 1 of HP-001: 1–5 and 10–14, 5 pairs",
	);
});

test("what is open stays open when a file has been read", async ({ page }) => {
	await page.clock.install({ time: 0 });
	await page.clock.pauseAt(1000);
	await opens(page, "slow");
	await expect(flat(page)).toBeVisible();
	await page.clock.runFor(400);
	await files(page).click();
	await expect(about(page).getByText("Being read…")).toHaveCount(2);
	await about(page).focus();
	await page.clock.runFor(2000);
	await expect(about(page).getByText("Being read…")).toHaveCount(1);
	await expect(about(page)).toContainText("The file has 2 entries");
	await expect(about(page)).toBeFocused();
	await page.clock.runFor(12000);
	await expect(about(page)).toContainText("Chains A and B are HP-001.");
	await expect(about(page)).toBeFocused();
});

/** The page's clock is moved until this is there: a file is asked for first, and that takes the time that it takes. */
const runsUntil = (page: Page, what: Locator) =>
	expect(async () => {
		await page.clock.runFor(200);
		await expect(what).toBeVisible({ timeout: 50 });
	}).toPass({ timeout: 20_000, intervals: [50] });
/** As when the record, or the version of a file, is another one: the page stays. */
const goesOnWith = (page: Page, cases: string) =>
	page.evaluate((of) => {
		history.pushState(null, "", `/?structure&files=${of}`);
		dispatchEvent(new PopStateEvent("popstate"));
	}, cases);

test("whoever is in a view goes on in it when its file is read again", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(drawing(page)).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("s");
	const stem = "Stem 1 of HP-001: 1–5 and 10–14, 5 pairs";
	await expect(selection(page)).toHaveText(stem);
	// Another version of the model.
	await goesOnWith(page, "gone");
	await expect(
		page.getByRole("button", { name: /another version/ }),
	).toBeVisible();
	await expect(model(page)).toBeFocused();
	await expect(selection(page)).toHaveText(stem);
	// Also where only the model is read again: the drawing beside it is not where they were.
	await goesOnWith(page, "gone,notes");
	await expect(page.getByRole("button", { name: /9 notes/ })).toBeVisible();
	await expect(model(page)).toBeFocused();
	await expect(selection(page)).toHaveText(stem);
	await drawing(page).focus();
	await goesOnWith(page, "ok,notes");
	await expect(page.getByRole("button", { name: /8 notes/ })).toBeVisible();
	await expect(drawing(page)).toBeFocused();
	// Whoever was in neither is not taken into one.
	await drawing(page).blur();
	await goesOnWith(page, "gone");
	await expect(
		page.getByRole("button", { name: /another version/ }),
	).toBeVisible();
	await expect(model(page)).toBeVisible();
	await expect(drawing(page)).toBeVisible();
	await page.waitForTimeout(100);
	expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
		"BODY",
	);
});

test("whoever asks for the 3D file again goes on in it, though the 2D file comes first", async ({
	page,
}) => {
	await page.clock.install({ time: 0 });
	await page.clock.pauseAt(1000);
	await opens(page, "late,once");
	const again = solid(page).getByRole("button", { name: "Read it again" });
	await runsUntil(page, again);
	await expect(drawing(page)).toHaveCount(0);
	await again.focus();
	await page.keyboard.press("Enter");
	await expect(solid(page)).toBeFocused();
	await runsUntil(page, drawing(page));
	await expect(model(page)).toHaveCount(0);
	await expect(solid(page)).toBeFocused();
	await runsUntil(page, model(page));
	await expect(model(page)).toBeFocused();
});

test("an answer that nobody waits for any more changes nothing", async ({
	page,
}) => {
	await page.clock.install({ time: 0 });
	await page.clock.pauseAt(1000);
	await opens(page, "slow");
	await expect(flat(page)).toBeVisible();
	await runsUntil(page, drawing(page));
	await expect(solid(page)).toContainText("Reading");
	await goesOnWith(page, "ok");
	await runsUntil(page, model(page));
	await page.clock.runFor(12000);
	await expect(model(page)).toBeVisible();
	await expect(solid(page)).not.toContainText("Reading");
});

test("a file is told as read for this record, and what it is no file of", async ({
	page,
}) => {
	await opens(page, "missing3d");
	await expect(solid(page)).toContainText("hairpin.pdb was not read");
	await page.getByRole("button", { name: "Read it again" }).click();
	await expect(solid(page)).toContainText("Tried 2 times");
	// For another record it has not been tried before.
	await goesOnWith(page, "missing3d,other");
	await expect(page.getByRole("heading", { name: "HP-002" })).toBeVisible();
	await expect(solid(page)).toContainText("hairpin.pdb was not read");
	await expect(solid(page)).not.toContainText("Tried");
	// The answer for one record is not taken for another.
	await goesOnWith(page, "ok");
	await expect(page.locator("[data-slot=note]")).toContainText(
		"All 5 pairs in chains A and B",
	);
	await goesOnWith(page, "ok,other");
	await expect(page.locator("[data-slot=note]")).toHaveText(
		"No chain of the file is HP-002, so nothing here is matched to its sequence",
	);
	await opens(page, "swapped");
	await expect(flat(page)).toContainText(
		"It is a 3D model, and not a secondary structure.",
	);
	await expect(solid(page)).toContainText(
		"It is a secondary structure, and not a 3D model.",
	);
	// To correct these would help nobody, and nothing is told of a picture that is not there.
	for (const view of [flat(page), solid(page)])
		await expect(view).toContainText(
			"Another file has to be chosen for this view.",
		);
	await expect(files(page)).toHaveAccessibleName(/ · 2 notes /);
	// A view is never empty without a word.
	await opens(page, "mute");
	await expect(flat(page)).toContainText("No reason was given.");
	await expect(solid(page)).toContainText("No reason was given.");
});

test("the name of the record is there beside long names of files", async ({
	page,
}) => {
	await opens(page, "ok,long,no2d,doubts");
	await expect(model(page)).toBeVisible();
	const button = files(page);
	/** Measured before it has settled it would be that of the last size. */
	const sizes = async (width: number) => {
		await page.setViewportSize({ width, height: 640 });
		await page.waitForTimeout(200);
	};
	const isWhole = (at: Locator) =>
		at.evaluate((one) => one.scrollWidth <= one.clientWidth);
	for (const width of [1280, 700, 480, 360, 320]) {
		await sizes(width);
		const box = await page
			.getByRole("heading", { name: "HP-001" })
			.boundingBox();
		expect(box?.width, `at ${width}`).toBeGreaterThan(50);
		await expect(button).toBeInViewport({ ratio: 1 });
		// How much there is to know of it is never cut.
		await expect(
			button.getByText(/\d+ notes$/).last(),
			`at ${width}`,
		).toBeInViewport({ ratio: 1 });
		expect(
			await button.evaluate((at) => at.scrollWidth <= at.clientWidth),
			`at ${width}`,
		).toBe(true);
		const [wide, has] = await page.evaluate(() => [
			document.documentElement.scrollWidth,
			innerWidth,
		]);
		expect(wide, `at ${width}`).toBeLessThanOrEqual(has);
	}
	// Where it is cut the whole of it can be read.
	await expect(button).toHaveAttribute("title", /final_version\.pdb · /);
	// Of a long name of the record nothing is cut either as long as there are names of files that can give way.
	const heading = page.getByRole("heading", { name: /^SAM-I/ });
	for (const cases of ["ok,doubts,gone", "ok,no2d,doubts,gone"]) {
		await sizes(1280);
		await opens(page, `${cases},long,named`);
		await expect(model(page)).toBeVisible();
		for (const width of [1280, 700, 640]) {
			await sizes(width);
			expect(await isWhole(heading), `${cases} at ${width}`).toBe(true);
		}
		for (const width of [1280, 700, 480, 360]) {
			await sizes(width);
			const count = button.getByText(/\d+ notes$/).last();
			expect(await isWhole(count), `${cases} at ${width}`).toBe(true);
			const [at, edge] = [
				await count.boundingBox(),
				await button.boundingBox(),
			];
			if (!at || !edge) throw new Error("no button");
			expect(at.x, `${cases} at ${width}`).toBeGreaterThan(edge.x);
			expect(at.x + at.width, `${cases} at ${width}`).toBeLessThan(
				edge.x + edge.width,
			);
		}
	}
});

test("whoever clicks something in the model has left the field of Go to", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await page.waitForTimeout(500);
	await model(page).focus();
	await page.keyboard.press("g");
	const field = page.getByRole("textbox", { name: /Go to/ });
	await expect(field).toBeFocused();
	const label = model(page)
		.locator("..")
		.locator("[data-label]", { hasText: "BNZ" })
		.first();
	const box = await label.boundingBox();
	if (!box) throw new Error("no label");
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	await expect(readout(page)).toContainText("BNZ 201");
	await expect(field).toHaveCount(0);
});

test("a chain of water is not copied as distances, and it is said why", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await opens(page, "wet");
	await expect(model(page)).toBeVisible();
	const copy = process.platform === "darwin" ? "Meta+c" : "Control+c";
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("chain W");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toContainText("Chain W");
	await page.waitForTimeout(600);
	await page.keyboard.press(copy);
	await expect(heard(page).or(readout(page)).first()).toBeAttached();
	await expect(
		page.locator("[aria-live=polite]", {
			hasText: "Nothing was copied: water is measured one by one",
		}),
	).toHaveCount(1);
	await page.keyboard.press("g");
	await page.keyboard.type("SOL 302");
	await page.keyboard.press("Enter");
	await expect(readout(page)).toContainText("SOL 302 in chain B · within 4 Å");
	await page.waitForTimeout(600);
	await page.keyboard.press(copy);
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toContain("within 4 Å, nearest atoms");
});

test("two files have their names where there is room, and else it is how many", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	for (const [width, text] of [
		[1280, "hairpin.dbn and hairpin.pdb · 5 notes"],
		[600, "2 files · 5 notes"],
		[360, "5 notes"],
	] as const) {
		await page.setViewportSize({ width, height: 640 });
		await expect(files(page)).toHaveAccessibleName(text);
		await expect(files(page)).toHaveAttribute(
			"title",
			"hairpin.dbn and hairpin.pdb · 5 notes",
		);
	}
});

test("what is near is told everywhere alike, also between a base that is matched and one that is not", async ({
	page,
}) => {
	await opens(page, "doubts");
	await expect(model(page)).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("g");
	await page.keyboard.type("A:112");
	await page.keyboard.press("Enter");
	// Its neighbour in the strand is bound to it, and is not said to touch it; the one across is.
	await expect(readout(page)).toContainText(
		"within 4 Å in chain A: C3 (A) 3.4 Å",
	);
	await expect(readout(page)).not.toContainText("U11");
	await page.getByRole("button", { name: "Shown as: Ribbon" }).click();
	await page.getByRole("menuitemradio", { name: "Table" }).click();
	const row = (number: string) =>
		page
			.getByRole("row")
			.filter({
				has: page.getByRole("gridcell", { name: number, exact: true }),
			})
			.first();
	await expect(row("112")).toContainText("C3 (A)");
	await expect(row("103")).toContainText("G 112");
	await expect(row("111")).not.toContainText("112");
});

test("of a loop that is selected with a ligand the nearest base is measured, and is copied first", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await model(page).focus();
	for (const text of ["hairpin loop 1", "BNZ, 6-9"]) {
		await page.keyboard.press("g");
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	}
	await expect(selection(page)).toContainText("BNZ 201");
	await expect(
		page.locator("[data-slot=note]", {
			hasText:
				"A9 in chain A to BNZ 201: 19.7 Å between the nearest atoms, C5 and C4 · the nearest of the bases that are selected · the file lacks atoms of A9",
		}),
	).toHaveCount(1);
	await page.waitForTimeout(600);
	await page.keyboard.press("ControlOrMeta+c");
	await expect
		.poll(
			async () =>
				(await page.evaluate(() => navigator.clipboard.readText())).split(
					"\n",
				)[1],
		)
		.toMatch(/\tA9\tA\t109\tC5\tBNZ\tA?\t?201\tC4\t19\.71\tnearest atoms$/);
});

test("what was told of a file that was still read is not told of the finished drawing", async ({
	page,
}) => {
	await page.clock.install({ time: 0 });
	await page.clock.pauseAt(1000);
	await opens(page, "late");
	await runsUntil(page, model(page));
	await model(page).focus();
	await page.keyboard.press("n");
	const isRead = "hairpin.dbn is still being read";
	await expect(readout(page)).toContainText(isRead);
	await page.keyboard.press("g");
	await page.keyboard.type("Stem 1");
	await page.keyboard.press("Enter");
	const says = page.locator("form").getByRole("status");
	await expect(says).toContainText(isRead);
	await runsUntil(page, drawing(page));
	await expect(readout(page)).not.toContainText(isRead);
	await expect(says).not.toContainText(isRead);
	// What was typed is there still, and leads there now.
	await page.keyboard.press("Enter");
	await expect(selection(page)).toContainText("Stem 1 of HP-001");
});

test("what was pointed at or dragged over is gone with the drawing that had it", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await opens(page, "ok");
	await expect(drawing(page)).toBeVisible();
	const loop = drawing(page).getByText("Hairpin loop 1", { exact: true });
	const at = await loop.boundingBox();
	if (!at) throw new Error("no loop");
	await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
	await expect(readout(page)).toContainText("Hairpin loop 1");
	await goesOnWith(page, "ok,unpaired");
	await expect(loop).toHaveCount(0);
	await expect(readout(page)).toHaveText("No base pairs");
	// Along the line: the pointer is down while another drawing comes.
	await page.getByRole("button", { name: "Drawn as: Drawing" }).click();
	await page.getByRole("menuitemradio", { name: "Arc diagram" }).click();
	await expect(drawing(page)).toBeVisible();
	await page.waitForTimeout(400);
	const placeOf = async (position: number) => {
		const box = await drawing(page)
			.locator(`[data-position="${position}"]`)
			.first()
			.boundingBox();
		if (!box) throw new Error(`no base ${position}`);
		return [box.x + box.width / 2, box.y + box.height / 2] as const;
	};
	await page.mouse.move(...(await placeOf(2)));
	await page.mouse.down();
	await page.mouse.move(...(await placeOf(6)), { steps: 6 });
	await expect(selection(page)).toHaveText("5 nt of HP-001 (2–6)");
	await goesOnWith(page, "ok");
	await expect(readout(page)).not.toHaveText("No base pairs");
	await page.mouse.up();
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type("12");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toHaveText(
		/^U12 of HP-001|^1 nt of HP-001 \(12\)/,
	);
});

test("whoever is in the table of the model, or in a menu of it, goes on there with another version", async ({
	page,
}) => {
	for (const cases of ["ok", "ok,no2d"]) {
		await opens(page, cases);
		await expect(model(page)).toBeVisible();
		await page.getByRole("button", { name: "Shown as: Ribbon" }).click();
		await page.getByRole("menuitemradio", { name: "Table" }).click();
		const table = page.getByRole("grid", { name: /^Residues of/ });
		await expect(table).toBeFocused();
		await goesOnWith(page, `${cases},gone`);
		await expect(files(page)).toHaveAccessibleName(/another version/);
		await expect(table, cases).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(readout(page)).toContainText("G2");
	}
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await page.getByRole("button", { name: "Shown as: Ribbon" }).click();
	await expect(page.getByRole("menu")).toBeVisible();
	await goesOnWith(page, "ok,gone");
	await expect(files(page)).toHaveAccessibleName(/another version/);
	await expect(page.getByRole("menu")).toHaveCount(0);
	await expect(model(page)).toBeFocused();
});

test("in a small window a file that comes later does not take the place of the one that is looked at", async ({
	page,
}) => {
	await page.setViewportSize({ width: 480, height: 640 });
	await opens(page, "ok,no2d");
	await model(page).focus();
	await page.keyboard.press("Home");
	await goesOnWith(page, "ok");
	await expect(
		page.getByRole("button", { name: "3D", exact: true }),
	).toHaveAttribute("aria-pressed", "true");
	await expect(model(page)).toBeFocused();
	await expect(flat(page)).toHaveCount(0);
	await page.getByRole("button", { name: "2D", exact: true }).click();
	await expect(drawing(page)).toBeVisible();
});

test("a second or a held press of the key that opened the list or led to bases selects nothing", async ({
	page,
}) => {
	// How long after the first a press still counts as the second is a matter of time, which a slow machine has more of.
	await page.clock.install({ time: 0 });
	await opens(page, "doubts,notes");
	await expect(model(page)).toBeVisible();
	const goes = async (text: string) => {
		await page.getByRole("button", { name: "Go to…" }).click();
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	};
	await goes("Stem 1");
	const isStem = /^Stem 1 of HP-001/;
	/** Once a press would have changed it. */
	const isStill = async (text: string | RegExp) => {
		await page.waitForTimeout(150);
		await expect(selection(page)).toHaveText(text);
	};
	await expect(selection(page)).toHaveText(isStem);
	// So much later the field of "Go to" keeps no press away any more.
	await page.clock.pauseAt(600_000);
	const button = files(page);
	await button.focus();
	// Twice, and held down.
	await page.keyboard.press("Enter");
	await page.clock.runFor(90);
	for (let i = 0; i < 4; i++) await page.keyboard.down("Enter");
	await page.keyboard.up("Enter");
	await expect(about(page)).toBeFocused();
	await isStill(isStem);
	const isLed = "2 nt of HP-001 (7–8)";
	const show = about(page).getByRole("button", { name: /^Not in chain A/ });
	await show.press("Enter");
	// The list gives the focus away a moment after it has closed.
	await page.clock.runFor(10);
	await expect(selection(page)).toHaveText(isLed);
	await expect(drawing(page)).toBeFocused();
	await page.clock.runFor(90);
	await page.keyboard.press("Enter");
	await isStill(isLed);
	// Held for longer than anyone waits for the second press.
	await button.press("Enter");
	await show.focus();
	for (let i = 0; i < 12; i++) {
		await page.keyboard.down("Enter");
		await page.clock.runFor(70);
	}
	await page.keyboard.up("Enter");
	await isStill(isLed);
	// Pressed again it selects the base with the cursor.
	await page.keyboard.press("Enter");
	await expect(selection(page)).not.toHaveText(isLed);
	// With the pointer nothing has to be waited for.
	await button.click();
	await show.click();
	await page.clock.runFor(10);
	await expect(drawing(page)).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(selection(page)).not.toHaveText(isLed);
});

test("a note that leads to bases closes the field of Go to", async ({
	page,
}) => {
	await opens(page, "doubts,notes");
	await expect(model(page)).toBeVisible();
	await page.getByRole("button", { name: "Go to…" }).click();
	const field = page.getByRole("textbox", { name: "Go to" });
	await expect(field).toBeVisible();
	await files(page).click();
	await about(page)
		.getByRole("button", { name: /^Not in chain A/ })
		.click();
	await expect(field).toHaveCount(0);
	await expect(selection(page)).toHaveText("2 nt of HP-001 (7–8)");
	await expect(drawing(page)).toBeFocused();
});

test("what was told of a file that is not read in the end is told no longer", async ({
	page,
}) => {
	await page.clock.install({ time: 0 });
	await page.clock.pauseAt(1000);
	await opens(page, "late,missing2d");
	await runsUntil(page, model(page));
	await model(page).focus();
	await page.keyboard.press("n");
	const isRead = "hairpin.dbn is still being read";
	await expect(readout(page)).toContainText(isRead);
	await runsUntil(page, flat(page).getByRole("button", { name: /again/ }));
	await expect(readout(page)).not.toContainText(isRead);
});

test("with values to colour by nothing of the header is cut either but names", async ({
	page,
}) => {
	for (const cases of ["ok,doubts,gone", "ok,no2d,doubts,gone"]) {
		await opens(page, `${cases},long,named,values`);
		await expect(model(page)).toBeVisible();
		const colour = page.getByRole("button", { name: /^Colour by/ });
		for (const width of [1280, 900, 768, 700, 600, 520, 480, 360]) {
			await page.setViewportSize({ width, height: 640 });
			await page.waitForTimeout(200);
			const at = `${cases} at ${width}`;
			const count = files(page)
				.getByText(/\d+ notes$/)
				.last();
			expect(
				await count.evaluate((one) => one.scrollWidth <= one.clientWidth),
				at,
			).toBe(true);
			const boxes = await Promise.all(
				[
					page.getByRole("heading", { name: /^SAM-I/ }),
					files(page),
					colour,
				].map((one) => one.boundingBox()),
			);
			const [name, button, menu] = boxes.map((box) => {
				if (!box) throw new Error("not there");
				return box;
			});
			const number = await count.boundingBox();
			if (!number) throw new Error("no number");
			expect(number.x + number.width, at).toBeLessThan(button.x + button.width);
			expect(name.width, at).toBeGreaterThan(90);
			expect(name.x + name.width, at).toBeLessThanOrEqual(button.x);
			// Beside each other or one below the other, and never one over the other.
			expect(
				button.x + button.width <= menu.x || button.y + button.height <= menu.y,
				at,
			).toBe(true);
			expect(menu.x + menu.width, at).toBeLessThanOrEqual(width);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
				at,
			).toBeLessThanOrEqual(width);
		}
	}
});

test("a note leads the model to what the file has in the place of its bases, and not to another copy that has them", async ({
	page,
}) => {
	await opens(page, "doubts");
	await expect(model(page)).toBeVisible();
	const away = solid(page).getByRole("button", { name: /^Selection is/ });
	// Close up on the other chain.
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type("B:104");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(600);
	await page.keyboard.press("t");
	await page.waitForTimeout(600);
	const shows = async () => {
		await files(page).click();
		await about(page)
			.getByRole("button", { name: /^Not matched/ })
			.click();
		await expect(about(page)).toHaveCount(0);
	};
	await shows();
	const isSelected = "112–114 of chain A and 3 nt of HP-001 (12–14)";
	const isAt = async () => {
		await page.waitForTimeout(500);
		await expect(away).toHaveCount(0);
		const label = await model(page)
			.locator("..")
			.locator("[data-slot=measured]", { hasText: "G1 (C6)" })
			.boundingBox();
		const pane = await model(page).boundingBox();
		if (!label || !pane) throw new Error("no line to G1");
		const at = (label.x + label.width / 2 - pane.x) / pane.width;
		expect(at).toBeGreaterThan(0.25);
		expect(at).toBeLessThan(0.75);
	};
	await isAt();
	// Asked for once more it stays there.
	await page.keyboard.press("t");
	await expect(page.locator("[aria-live=polite].sr-only").last()).toContainText(
		"What is selected is in view in chain A",
	);
	await isAt();
	await expect(selection(page)).toHaveText(isSelected);
	// Asked for by the same note it is the same, and there is nothing to undo but the first time.
	await shows();
	await isAt();
	await expect(selection(page)).toHaveText(isSelected);
	await page.keyboard.press("ControlOrMeta+z");
	await expect(selection(page)).toHaveText("1 nt of HP-001 (4)");
	await page.keyboard.press("ControlOrMeta+Shift+z");
	await expect(selection(page)).toHaveText(isSelected);
	// One is taken out: the others are not measured to those of the other chain.
	await page.keyboard.press("Space");
	await expect(selection(page)).toHaveText(
		"112–114 of chain A and 2 nt of HP-001 (13–14)",
	);
	const copies = page.locator("[data-slot=copies]");
	await expect(copies).toHaveText("measured in chain A");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(selection(page)).toHaveText(isSelected);
	// Of a chain that is hidden it is not said that these bases are in it.
	await page.getByRole("button", { name: /^Parts/ }).click();
	await page.getByRole("menuitemcheckbox", { name: /^Chain A/ }).click();
	await expect(copies).toHaveText("in chain B");
});

test("the list of the notes shows that the keyboard is on it, and to whoever clicked it does not", async ({
	page,
}) => {
	await opens(page, "doubts");
	await expect(model(page)).toBeVisible();
	const line = () =>
		about(page).evaluate((at) => getComputedStyle(at).outlineStyle);
	await files(page).click();
	await expect(about(page)).toBeFocused();
	expect(await line()).toBe("none");
	await page.keyboard.press("Escape");
	await expect(files(page)).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(about(page)).toBeFocused();
	expect(await line()).toBe("solid");
});

test("a key that is held down in the model selects once", async ({ page }) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("n");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toHaveText("1 nt of HP-001 (6)");
	await page.keyboard.down("Enter");
	await page.keyboard.press("ArrowRight");
	// The key repeats: it is no new press.
	for (let i = 0; i < 3; i++) await page.keyboard.down("Enter");
	await page.waitForTimeout(150);
	await expect(selection(page)).toHaveText("1 nt of HP-001 (6)");
	await page.keyboard.up("Enter");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toHaveText("1 nt of HP-001 (7)");
});

test("bases that were selected in a copy stay there when it is hidden, also where it lacks some of them", async ({
	page,
}) => {
	await opens(page, "doubts");
	await expect(model(page)).toBeVisible();
	const copies = page.locator("[data-slot=copies]");
	const parts = page.getByRole("button", { name: /^Parts/ });
	const goes = async (text: string) => {
		await page.getByRole("button", { name: "Go to…" }).click();
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
		await expect(page.locator("form")).toHaveCount(0);
	};
	const turns = async () => {
		await parts.click();
		await page.getByRole("menuitemcheckbox", { name: /^Chain A/ }).click();
		await page.keyboard.press("Escape");
		await expect(parts).toBeFocused();
	};
	const isGone = "in chain A (hidden), also in chain B";
	// 7 and 8 are missing there, and 12 to 14 could not be matched. With a ligand it is the copy that is measured to, though nobody has
	// chosen one yet: that comes first.
	for (const text of ["BNZ, 5-9", "A:105-109", "Stem 1"]) {
		// Whoever is on that chain stays on it.
		if (text === "Stem 1") await goes("A:104");
		await goes(text);
		await expect(copies).toContainText("in chain A");
		await turns();
		await expect(copies, text).toHaveText(isGone);
		await expect(solid(page), text).not.toContainText("in chain B to");
		await turns();
		await expect(copies, text).not.toContainText("hidden");
		await expect(copies, text).toContainText("in chain A");
	}
});

test("what is asked for by name again is no step, and anything else is one", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	const copies = page.locator("[data-slot=copies]");
	const parts = page.getByRole("button", { name: /^Parts/ });
	const goes = async (text: string) => {
		await page.getByRole("button", { name: "Go to…" }).click();
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
		await expect(page.locator("form")).toHaveCount(0);
	};
	const back = () => page.keyboard.press("ControlOrMeta+z");
	const [at9, at11] = ["(9)", "(11)"];
	await goes("BNZ, 9");
	await expect(selection(page)).toContainText(at9);
	await goes("BNZ, 9");
	// Another base.
	await goes("BNZ, 11");
	await expect(selection(page)).toContainText(at11);
	await back();
	await expect(selection(page)).toContainText(at9);
	// The same one in another copy.
	const was = await copies.textContent();
	await goes("BNZ, B:109");
	await expect(copies).not.toHaveText(was ?? "");
	await back();
	await expect(copies).toHaveText(was ?? "");
	await expect(selection(page)).toContainText(at9);
	// The same, for which its chain is shown again.
	await parts.click();
	await page.getByRole("menuitemcheckbox", { name: /^Chain A/ }).click();
	await page.keyboard.press("Escape");
	await expect(parts).toContainText("1 hidden");
	await goes("BNZ, 9");
	await expect(parts).not.toContainText("hidden");
	await back();
	await expect(parts).toContainText("1 hidden");
	await back();
	await expect(parts).not.toContainText("hidden");
	await back();
	await expect(selection(page)).not.toContainText(at9);
});
