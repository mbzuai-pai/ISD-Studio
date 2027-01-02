// A record with the files of its structures, as Studio answers about them: what stands where while they are read, where one cannot be,
// and what a person is told of them (docs/design/workspace-interaction.md, section 13, "Files").
import { expect, type Locator, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";

test.use({
	baseURL: DEV,
	reducedMotion: "reduce",
	viewport: { width: 1280, height: 824 },
});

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
/** What is told of a file, once its name over the view is pressed. */
const about = (page: Page) => page.getByRole("dialog", { name: /^hairpin/ });
/** The name of the file over its view. */
const fileOver = (page: Page, view: "2D" | "3D") =>
	page.locator(`[data-view="${view}"] [data-slot=file]`);
const CHECK = " something to check";
const goes = async (page: Page, where: string) => {
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type(where);
	await page.keyboard.press("Enter");
	await expect(page.locator("form")).toHaveCount(0);
};

test("a drawing and a model of the files are linked, and it is told what is in them", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(drawing(page)).toBeVisible();
	await expect(model(page)).toBeVisible();
	// Nothing is written under them until there is something to say.
	await expect(readout(page)).toHaveText("");
	await expect(selection(page)).toHaveText("");
	await model(page).focus();
	await page.keyboard.press("n");
	await page.keyboard.press("s");
	await expect(selection(page)).toHaveText(
		"Hairpin loop 1 of HP-001: 6–9, 4 nt",
	);
	await expect(readout(page)).toContainText("Hairpin loop 1");
	// Each view has the name of its file over it, and what is to be known of that one behind it.
	const button = fileOver(page, "3D");
	await expect(button).toHaveAccessibleName("hairpin.pdb");
	await expect(button.locator(".text-warning")).toHaveCount(0);
	await fileOver(page, "2D").click();
	await expect(
		page.getByRole("dialog", { name: "hairpin.dbn" }).getByRole("listitem"),
	).toHaveText(["The file has 2 entries, and only the first is shown."]);
	await page.keyboard.press("Escape");
	await expect(fileOver(page, "2D")).toBeFocused();
	await button.click();
	const told = page.getByRole("dialog", { name: "hairpin.pdb" });
	await expect(told).toContainText(
		"Chains A and B are HP-001. Chain P: protein, 6 residues.",
	);
	await expect(told).toContainText(
		"Studio matched chains A and B to HP-001 by comparing the sequences. Nobody has checked this yet.",
	);
	await expect(told).not.toContainText("2 entries");
	await expect(told.getByRole("listitem")).toHaveCount(4);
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
	// Its sequence and what was measured are there already.
	await expect(page.getByRole("button", { name: "Go to…" })).toBeVisible();
	// A file that is not read yet is not one of which nothing has to be known.
	for (const view of ["2D", "3D"] as const) {
		await fileOver(page, view).click();
		await expect(about(page)).toHaveText("Being read…");
		await page.keyboard.press("Escape");
		await expect(about(page)).toHaveCount(0);
	}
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
	// The name of the file stands over it, and is not said again.
	await expect(solid(page)).toHaveText(
		"hairpin.pdbThe file is missing or cannot be read.Read it again",
	);
	await expect(heard(page)).toContainText(
		"hairpin.pdb: The file is missing or cannot be read",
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
	await expect(solid(page)).toContainText("Tried 2 times");
	await expect(heard(page)).toContainText(
		"hairpin.pdb was still not read, tried 2 times. The file is missing or cannot be read",
	);
	// The name has the sign, and behind it is the reason.
	const name = fileOver(page, "3D");
	await expect(name.getByLabel("something to check")).toBeVisible();
	// Its reason stands in the pane, and there is no more behind the name.
	expect(await name.evaluate(({ tagName }) => tagName)).toBe("P");
	await expect(fileOver(page, "2D")).toHaveAccessibleName(
		"hairpin.dbn · entry 1 of 2",
	);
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
	await expect(solid(page)).toContainText("Line 212");
	await expect(solid(page)).not.toContainText("Tried");
});

test("a secondary structure of another sequence is not drawn, and the model is shown without pairs", async ({
	page,
}) => {
	await opens(page, "differs");
	await expect(flat(page)).toContainText("Not drawn");
	// How much of a file is shown is no question where none of it is.
	await expect(fileOver(page, "2D")).toHaveAccessibleName(
		`hairpin.dbn${CHECK}`,
	);
	await expect(flat(page)).toContainText(
		"1 base differs from HP-001: C5 is A in the file.",
	);
	await expect(model(page)).toBeVisible();
	// There is a file of its pairs: nobody is told that none are known.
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
	await expect(flat(page)).toContainText(
		"The file is missing or cannot be read.",
	);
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
	await expect(selection(page)).toHaveText("G1 of HP-001");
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
	await page.setViewportSize({ width: 700, height: 772 });
	await expect(heads.filter({ hasText: "Within 4 Å" })).toBeVisible();
	await page.keyboard.press("?");
	const keys = page.getByRole("dialog", { name: "Keys" });
	await expect(keys).toContainText("The base before, the base after");
	await expect(keys).not.toContainText("stem or loop");
	await expect(keys).not.toContainText("paired");
});

test("what has to be checked has a sign beside the name of its file, and comes first", async ({
	page,
}) => {
	await opens(page, "doubts,gone,notes");
	const button = fileOver(page, "3D");
	// That it is another version is said beside its name, before how much of it is shown.
	await expect(button).toHaveAccessibleName(
		`hairpin.pdb · other version${CHECK}`,
	);
	await expect(button.locator(".text-warning")).toHaveCount(1);
	// The other file has nothing of the kind.
	await expect(fileOver(page, "2D")).toHaveAccessibleName(
		"hairpin.dbn · entry 1 of 2",
	);
	await button.click();
	const notes = about(page).getByRole("listitem");
	await expect(notes).toHaveText([
		"This is hairpin.pdb as it is now: the version that this record had is no longer there.",
		"Part of chain A fits HP-001 in more than one way, so that part is not matched.",
		"Chain A: 2 bases differ from HP-001: G2 is A in the file and C3 is AShow",
		"Not matched in chain A: 12–14 (112–114 in the file)Show",
		"Not in chain A: 7–8 (would be 107–108)Show",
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
	await expect(model(page)).toBeFocused();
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
	await fileOver(page, "3D").click();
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
		"SOL 302 in chain B · G1 (101) 3.3 Å",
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
	await expect(readout(page)).toContainText("base A, not G (102) in chain A");
	// What fits in more than one way may well be of the record.
	await page.keyboard.press("g");
	await page.keyboard.type("A:113");
	await page.keyboard.press("Enter");
	const isOpen = "C 113 in chain A · not matched to HP-001 · G2 (A 102) 3.4 Å";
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
	await page.setViewportSize({ width: 360, height: 592 });
	await opens(page, "broken,missing2d");
	await expect(flat(page)).toContainText("The file is missing");
	await page.getByRole("button", { name: /^3D/ }).click();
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
	await page.setViewportSize({ width: 480, height: 812 });
	await opens(page, "once2d");
	await expect(flat(page)).toContainText(
		"The file is missing or cannot be read.",
	);
	await page.getByRole("button", { name: "3D", exact: true }).click();
	await expect(model(page)).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("Home");
	await page.keyboard.press("Shift+ArrowRight");
	const two = "2 nt of HP-001 (1–2)";
	await expect(selection(page)).toHaveText(two);
	await page.setViewportSize({ width: 1280, height: 892 });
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
	// In a small window the person stays in the view that they are in.
	await page.setViewportSize({ width: 480, height: 812 });
	await expect(flat(page)).toHaveCount(0);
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
	await fileOver(page, "2D").click();
	await expect(about(page)).toHaveText("Being read…");
	await about(page).focus();
	await page.clock.runFor(2000);
	await expect(drawing(page)).toBeAttached();
	await expect(about(page)).toHaveText(
		"The file has 2 entries, and only the first is shown.",
	);
	await expect(about(page)).toBeFocused();
	await page.keyboard.press("Escape");
	await page.clock.runFor(50);
	await expect(fileOver(page, "2D")).toBeFocused();
	await fileOver(page, "3D").click();
	await expect(about(page)).toHaveText("Being read…");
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
	const isAnother = () =>
		expect(fileOver(page, "3D")).toHaveAccessibleName(
			`hairpin.pdb · other version${CHECK}`,
		);
	/** Once the file has been read again there is another drawing of it. */
	const readsAgain = async (view: Locator, cases: string) => {
		await view.evaluate((at: HTMLElement) => {
			at.dataset.was = "";
		});
		await goesOnWith(page, cases);
		await expect(page.locator("[data-was]")).toHaveCount(0);
	};
	await goesOnWith(page, "gone");
	await isAnother();
	await expect(model(page)).toBeFocused();
	await expect(selection(page)).toHaveText(stem);
	// Also where only the model is read again: the drawing beside it is not where they were.
	await readsAgain(model(page), "gone,notes");
	await expect(model(page)).toBeFocused();
	await expect(selection(page)).toHaveText(stem);
	await drawing(page).focus();
	await readsAgain(model(page), "ok,notes");
	await expect(drawing(page)).toBeFocused();
	// Whoever was in neither is not taken into one.
	await drawing(page).blur();
	await goesOnWith(page, "gone");
	await isAnother();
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
	await expect(solid(page)).toContainText(
		"The file is missing or cannot be read.",
	);
	await page.getByRole("button", { name: "Read it again" }).click();
	await expect(solid(page)).toContainText("Tried 2 times");
	// For another record it has not been tried before.
	await goesOnWith(page, "missing3d,other");
	await expect(page.getByRole("heading", { name: "HP-002" })).toBeVisible();
	await expect(solid(page)).toContainText(
		"The file is missing or cannot be read.",
	);
	await expect(solid(page)).not.toContainText("Tried");
	// The answer for one record is not taken for another.
	await goesOnWith(page, "ok");
	await expect(model(page)).toBeVisible();
	await expect(page.locator("[data-slot=note]")).toHaveCount(0);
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
	for (const [view, name] of [
		["2D", "hairpin.dbn"],
		["3D", "hairpin.pdb"],
	] as const)
		await expect(fileOver(page, view)).toHaveText(name);
	// A view is never empty without a word.
	await opens(page, "mute");
	await expect(flat(page)).toContainText("No reason was given.");
	await expect(solid(page)).toContainText("No reason was given.");
});

test("of the names only those of files are cut, and nothing goes out of a pane at any width", async ({
	page,
}) => {
	for (const cases of [
		"ok,long,named,doubts,values",
		"ok,no2d,long,named,doubts,gone",
		"ok,long",
	]) {
		await page.setViewportSize({ width: 1280, height: 812 });
		await opens(page, cases);
		await expect(model(page)).toBeVisible();
		for (const width of [1280, 1000, 900, 768, 700, 600, 480, 360, 320]) {
			await page.setViewportSize({ width, height: 812 });
			// Measured before it has settled it would be that of the last size.
			await page.waitForTimeout(200);
			const at = `${cases} at ${width}`;
			const out = await page.evaluate(() => {
				const views = [...document.querySelectorAll("[data-view]")];
				return views.flatMap((view) => {
					const pane = view.getBoundingClientRect();
					const all = [...view.querySelectorAll("button")]
						.filter((one) => one.checkVisibility())
						.map((one) => ({ one, box: one.getBoundingClientRect() }));
					const head = all.filter(({ box }) => box.top < pane.top + 40);
					return [
						...head
							.filter(
								({ box }) => box.left < pane.left || box.right > pane.right,
							)
							.map(({ one }) => `${one.textContent} is out of its pane`),
						// Beside each other, and never one over the other or in a second line.
						...head
							.filter(
								({ box }, i) => i > 0 && box.left < head[i - 1].box.right - 1,
							)
							.map(({ one }) => `${one.textContent} is over the one before it`),
						...head
							.filter(
								({ one }) =>
									one.dataset.slot !== "file" &&
									one.scrollWidth > one.clientWidth,
							)
							.map(({ one }) => `${one.textContent} is cut`),
					];
				});
			});
			expect(out, at).toEqual([]);
			expect(
				await page.evaluate(() => document.documentElement.scrollWidth),
				at,
			).toBeLessThanOrEqual(width);
			// The sign is there at any width, also where there is no room for a name.
			const name = page.locator("[data-slot=file]").last();
			if ((await solid(page).count()) === 0) continue;
			await expect(name.locator(".text-warning"), at).toHaveCount(
				cases === "ok,long" ? 0 : 1,
			);
			await expect(
				name.locator("svg:visible, span:not(.sr-only):visible"),
				at,
			).not.toHaveCount(0);
			// Where it is cut the whole of it can be read.
			await name.hover();
			const words = name.locator("span").first();
			if (await words.evaluate((one) => one.scrollWidth > one.clientWidth))
				await expect(name).toHaveAttribute("title", /final_version\.pdb$/);
			else await expect(name).not.toHaveAttribute("title");
			await page.mouse.move(0, 0);
			// Of a name so short that nobody could tell files by it nothing is left but the sign.
			const room = await words.evaluate(
				(one) => one.getBoundingClientRect().width,
			);
			expect(room <= 1 || room > 36, `${room} px ${at}`).toBe(true);
		}
	}
});

test("the record has its name beside whatever else is in the header", async ({
	page,
}) => {
	await opens(page, "ok,long,named,doubts,values");
	await expect(model(page)).toBeVisible();
	const heading = page.getByRole("heading", { name: /^SAM-I/ });
	const colour = page.getByRole("button", { name: /^Colour by/ });
	for (const width of [1280, 900, 700, 600, 480, 360]) {
		await page.setViewportSize({ width, height: 812 });
		await page.waitForTimeout(200);
		const [name, menu] = await Promise.all(
			[heading, colour].map((one) => one.boundingBox()),
		);
		if (!name || !menu) throw new Error("not there");
		expect(name.width, `at ${width}`).toBeGreaterThan(90);
		expect(
			name.x + name.width <= menu.x || name.y + name.height <= menu.y,
			`at ${width}`,
		).toBe(true);
		expect(menu.x + menu.width, `at ${width}`).toBeLessThanOrEqual(width);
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
	await expect(readout(page)).toContainText("SOL 302 in chain B · G1 ");
	await page.waitForTimeout(600);
	await page.keyboard.press(copy);
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toContain("within 4 Å, nearest atoms");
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
		"G 112 in chain A · not matched to HP-001 · C3 (A 103) 3.4 Å",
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
	// The field stands where the line is.
	await expect(readout(page)).toHaveCount(0);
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
	await expect(readout(page)).toHaveText("");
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
	await expect(fileOver(page, "2D")).toBeVisible();
	await page.mouse.up();
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type("12");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toHaveText(/^G12 of HP-001/);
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
		await expect(fileOver(page, "3D")).toHaveAccessibleName(
			`hairpin.pdb · other version${CHECK}`,
		);
		await expect(table, cases).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(readout(page)).toContainText("G2");
	}
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await page.getByRole("button", { name: "Shown as: Ribbon" }).click();
	await expect(page.getByRole("menu")).toBeVisible();
	await goesOnWith(page, "ok,gone");
	await expect(fileOver(page, "3D")).toHaveAccessibleName(
		`hairpin.pdb · other version${CHECK}`,
	);
	await expect(page.getByRole("menu")).toHaveCount(0);
	await expect(model(page)).toBeFocused();
});

test("in a small window a file that comes later does not take the place of the one that is looked at", async ({
	page,
}) => {
	await page.setViewportSize({ width: 480, height: 812 });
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
	const button = fileOver(page, "3D");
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
	await expect(model(page)).toBeFocused();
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
	await expect(model(page)).toBeFocused();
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
	await fileOver(page, "3D").click();
	await about(page)
		.getByRole("button", { name: /^Not in chain A/ })
		.click();
	await expect(field).toHaveCount(0);
	await expect(selection(page)).toHaveText("2 nt of HP-001 (7–8)");
	await expect(model(page)).toBeFocused();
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
		await fileOver(page, "3D").click();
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
		"is in view in chain A",
	);
	await isAt();
	await expect(selection(page)).toHaveText(isSelected);
	// Asked for by the same note it is the same, and there is nothing to undo but the first time.
	await shows();
	await isAt();
	await expect(selection(page)).toHaveText(isSelected);
	await page.keyboard.press("ControlOrMeta+z");
	await expect(selection(page)).toHaveText("A4 of HP-001");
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
	await fileOver(page, "3D").click();
	await expect(about(page)).toBeFocused();
	expect(await line()).toBe("none");
	await page.keyboard.press("Escape");
	await expect(fileOver(page, "3D")).toBeFocused();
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
	await expect(selection(page)).toHaveText("G6 of HP-001");
	await page.keyboard.down("Enter");
	await page.keyboard.press("ArrowRight");
	// The key repeats: it is no new press.
	for (let i = 0; i < 3; i++) await page.keyboard.down("Enter");
	await page.waitForTimeout(150);
	await expect(selection(page)).toHaveText("G6 of HP-001");
	await page.keyboard.up("Enter");
	await page.keyboard.press("Enter");
	await expect(selection(page)).toHaveText("A7 of HP-001");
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

test("a base that was selected in a copy is meant there again once that is shown", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	const copies = page.locator("[data-slot=copies]");
	const parts = page.getByRole("button", { name: /^Parts/ });
	const turns = async () => {
		await parts.click();
		await page.getByRole("menuitemcheckbox", { name: /^Chain B/ }).click();
		await page.keyboard.press("Escape");
		await expect(parts).toBeFocused();
	};
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type("B:105-109");
	await page.keyboard.press("Enter");
	await expect(page.locator("form")).toHaveCount(0);
	await expect(copies).toContainText("in chain B");
	const was = await copies.textContent();
	await turns();
	await expect(copies).toContainText("in chain B (hidden)");
	await turns();
	await expect(copies).toHaveText(was ?? "");
});

const goesTo = async (page: Page, text: string) => {
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type(text);
	await page.keyboard.press("Enter");
	await expect(page.locator("form")).toHaveCount(0);
};
const goesBack = (page: Page) => page.keyboard.press("ControlOrMeta+z");
const [at9, at11] = ["A9 of", "U11 of"];
test("what is asked for by name again is no step, and anything else is one", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	const copies = page.locator("[data-slot=copies]");
	await goesTo(page, "BNZ, 9");
	await expect(selection(page)).toContainText(at9);
	await goesTo(page, "BNZ, 9");
	// Another base.
	await goesTo(page, "BNZ, 11");
	await expect(selection(page)).toContainText(at11);
	await goesBack(page);
	await expect(selection(page)).toContainText(at9);
	// The same one in another copy.
	const was = await copies.textContent();
	await goesTo(page, "BNZ, B:109");
	await expect(copies).not.toHaveText(was ?? "");
	await goesBack(page);
	await expect(copies).toHaveText(was ?? "");
	await expect(selection(page)).toContainText(at9);
	await goesBack(page);
	await expect(selection(page)).not.toContainText(at9);
});

test("the same base asked for again is a step where its chain is shown for it", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	const parts = page.getByRole("button", { name: /^Parts/ });
	await goesTo(page, "BNZ, 9");
	await expect(selection(page)).toContainText(at9);
	await parts.click();
	await page.getByRole("menuitemcheckbox", { name: /^Chain A/ }).click();
	await page.keyboard.press("Escape");
	await expect(parts).toContainText("1 hidden");
	await goesTo(page, "BNZ, 9");
	await expect(parts).not.toContainText("hidden");
	await goesBack(page);
	await expect(parts).toContainText("1 hidden");
	await goesBack(page);
	await expect(parts).not.toContainText("hidden");
	await goesBack(page);
	await expect(selection(page)).not.toContainText(at9);
});

test("bases that have to be checked have a sign in the drawing, whichever way it is drawn", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	const signs = drawing(page).locator("[data-slot=to-check]");
	await expect(signs).toHaveCount(0);
	await opens(page, "doubts");
	// Other ones in the file, and those that could not be matched.
	await expect(signs).toHaveAttribute("data-of", "2 3 12 13 14");
	/** Each sign is at its base, and the letter in it can be read. */
	const areAtTheirs = async () => {
		await page.waitForTimeout(400);
		const [all, bases] = await Promise.all([
			signs.evaluate((at) => {
				const path = at as unknown as SVGPathElement;
				const { left, top, width, height } = path.getBoundingClientRect();
				return { left, top, right: left + width, bottom: top + height };
			}),
			Promise.all(
				[2, 3, 12, 13, 14].map((position) =>
					drawing(page)
						.locator(`circle[data-position="${position}"]`)
						.boundingBox(),
				),
			),
		]);
		for (const box of bases) {
			if (!box) throw new Error("no base");
			expect(box.x + box.width / 2).toBeGreaterThan(all.left - box.width);
			expect(box.x + box.width / 2).toBeLessThan(all.right + box.width);
			expect(box.y + box.height / 2).toBeGreaterThan(all.top - box.height);
			expect(box.y + box.height / 2).toBeLessThan(all.bottom + box.height);
		}
	};
	await areAtTheirs();
	await page.getByRole("button", { name: "Drawn as: Drawing" }).click();
	await page.getByRole("menuitemradio", { name: "Arc diagram" }).click();
	await expect(signs).toHaveAttribute("data-of", "2 3 12 13 14");
	await areAtTheirs();
	// They are about the file of the model, and go with it.
	await goesOnWith(page, "ok");
	await expect(signs).toHaveCount(0);
});

test("a view that is closed has the sign on its button, and has it no longer once it is open", async ({
	page,
}) => {
	await opens(page, "doubts");
	await expect(model(page)).toBeVisible();
	const views = page.getByRole("group", { name: "Views" });
	const sign = views.locator(".text-warning");
	await expect(sign).toHaveCount(0);
	const three = views.getByRole("button", { name: /^3D/ });
	await three.click();
	await expect(solid(page)).toHaveCount(0);
	await expect(three).toHaveAccessibleName(`3D${CHECK}`);
	await expect(sign).toHaveCount(1);
	await three.click();
	await expect(solid(page)).toBeVisible();
	await expect(sign).toHaveCount(0);
	// And one of whose file there is nothing to check has none.
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await three.click();
	await expect(solid(page)).toHaveCount(0);
	await expect(three).toHaveAccessibleName("3D");
});

test("nothing is written twice of what is selected, and the drawings stay where they are", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	const boxes = () =>
		Promise.all([drawing(page), model(page)].map((one) => one.boundingBox()));
	const were = await boxes();
	await drawing(page).getByText("Hairpin loop 1", { exact: true }).click();
	await page.mouse.move(5, 5);
	await expect(selection(page)).toHaveText(
		"Hairpin loop 1 of HP-001: 6–9, 4 nt",
	);
	await expect(readout(page)).toHaveText("");
	// The name of the record stands over the views: beside the selection only who hears the page is told it again.
	await expect(selection(page).locator(".sr-only")).toHaveText([" of HP-001"]);
	// In which chains it is the outlines show, and "7–8 missing" what one of them lacks.
	const copies = page.locator("[data-slot=copies]");
	await expect(copies).toHaveText("2 of 4 in chain A, all in chain B");
	await expect(copies).toHaveClass(/sr-only/);
	const missing = page
		.locator("[data-slot=note]")
		.filter({ hasText: "Not in chain A: 7–8" });
	await expect(missing).toHaveCount(1);
	await expect(missing).toHaveClass(/sr-only/);
	expect(await boxes()).toEqual(were);
	// Of one base the line tells what the bar does not.
	await drawing(page).locator('circle[data-position="4"]').click();
	await page.mouse.move(5, 5);
	await expect(readout(page)).toContainText("A4 · paired with U11 · Stem 1");
	expect(await boxes()).toEqual(were);
	// Once its chain is hidden it is seen where it is meant.
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type("A:104");
	await page.keyboard.press("Enter");
	await page.getByRole("button", { name: /^Parts/ }).click();
	await page.getByRole("menuitemcheckbox", { name: /^Chain A/ }).click();
	await expect(copies).toHaveText("in chain A (hidden), also in chain B");
	await expect(copies).not.toHaveClass(/sr-only/);
});

test("the number on a line tells the rest under the pointer, and is written below only where it has no room", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type("3, 9");
	await page.keyboard.press("Enter");
	const pane = model(page).locator("..");
	const numbers = pane.locator("[data-slot=measured]");
	await expect(numbers).toHaveText(["10.2 Å", "10.2 Å"]);
	const far = page
		.locator("[data-slot=note]")
		.filter({ hasText: "C3 to A9: 10.2 Å in chains A and B" });
	// Of atoms that are not there nobody can measure: the number can be too large, and that is written.
	await expect(far).not.toHaveClass(/sr-only/);
	await expect(far.locator(".text-warning")).toHaveCount(1);
	await expect(far).toContainText("the file lacks atoms of C3 and A9");
	await page.waitForTimeout(500);
	for (const [i, chain] of ["A", "B"].entries()) {
		const box = await numbers.nth(i).boundingBox();
		if (!box) throw new Error("no number");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await expect(readout(page)).toHaveText(
			`C3 in chain ${chain} to A9 in chain ${chain}: 10.2 Å between the nearest atoms, C4 and C6 · the file lacks atoms of C3 and A9`,
		);
	}
	// Its line tells the same, a little beside the number.
	const line = pane.locator("[data-slot=measure] line").first();
	const at = await line.evaluate((one: SVGLineElement) => {
		const matrix = one.getScreenCTM() ?? undefined;
		const { x, y } = one
			.getPointAtLength(one.getTotalLength() * 0.27)
			.matrixTransform(matrix);
		return { x, y };
	});
	await page.mouse.move(at.x, at.y);
	await expect(readout(page)).toContainText(
		"C3 in chain A to A9 in chain A: 10.2 Å between the nearest atoms",
	);
	// From there to the empty ground beside it: it is told no longer.
	const ground = await model(page).boundingBox();
	if (!ground) throw new Error("no model");
	await page.mouse.move(ground.x + 8, ground.y + ground.height - 8);
	await expect(readout(page)).toContainText("C3 · paired with G12");
	// So small that no number has room on its line.
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type("3, 5");
	await page.keyboard.press("Enter");
	const near = page
		.locator("[data-slot=note]")
		.filter({ hasText: "C3 to C5: " });
	await expect(near).toHaveCount(1);
	await page.setViewportSize({ width: 700, height: 300 });
	await page.getByRole("button", { name: "3D", exact: true }).click();
	await model(page).focus();
	for (let i = 0; i < 14; i++) await page.keyboard.press("-");
	await expect(numbers).toHaveCount(0);
	// In so low a pane it waits with the other notes.
	const folded = page.getByRole("button", { name: /notes$/ });
	if ((await folded.count()) > 0) await folded.click();
	await expect(near).toBeVisible();
	await expect(near).not.toHaveClass(/sr-only/);
});

test("the names in a model begin on what they name", async ({ page }) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await model(page).focus();
	await page.keyboard.press("Home");
	for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toContainText("A4");
	await page.waitForTimeout(500);
	const pane = model(page).locator("..");
	// In each copy: the ring of the cursor, and in it the end of the line of its name.
	const off = await pane.evaluate((at) => {
		const middleOf = (one: Element) => {
			const { x, y, width, height } = one.getBoundingClientRect();
			return [x + width / 2, y + height / 2, width / 2];
		};
		const rings = [...at.querySelectorAll("[data-slot=drawing-cursor]")];
		const lines = [
			...at.querySelectorAll<SVGPathElement>('path[data-line="4"]'),
		];
		return lines.map((line) => {
			const start = line
				.getPointAtLength(0)
				.matrixTransform(line.getScreenCTM() ?? undefined);
			return Math.min(
				...rings.map((ring) => {
					const [x, y] = middleOf(ring);
					return Math.hypot(start.x - x, start.y - y);
				}),
			);
		});
	});
	expect(off).toHaveLength(2);
	for (const one of off) expect(one).toBeLessThan(2);
});

test("a base is marked where the pointer is on it, and its sign is a part of it", async ({
	page,
}) => {
	await opens(page, "doubts");
	await expect(drawing(page)).toBeVisible();
	const base = await drawing(page)
		.locator('circle[data-position="12"]')
		.boundingBox();
	if (!base) throw new Error("no base");
	const ring = drawing(page).locator("[data-slot=pointed]");
	const outline = page.locator("[data-slot=drawing-outline]");
	await page.mouse.move(base.x + base.width / 2, base.y + base.height / 2);
	await expect(ring).toHaveCount(1);
	await expect(outline).toHaveCount(0);
	// The corner of the sign that stands out of the circle.
	await page.mouse.move(base.x + base.width * 0.97, base.y + 3);
	await expect(ring).toHaveCount(1);
	await expect(outline).toHaveCount(0);
	await expect(readout(page)).toContainText("G12");
	await page.mouse.click(base.x + base.width * 0.97, base.y + 3);
	await expect(selection(page)).toHaveText("G12 of HP-001");
});

test("a colour that is chosen with the pointer leads to no base, and what is there already is not offered", async ({
	page,
}) => {
	await opens(page, "ok,values");
	await expect(model(page)).toBeVisible();
	await page.getByRole("button", { name: /^Colour by/ }).click();
	await page.getByRole("menuitemradio", { name: "No colour" }).click();
	await expect(drawing(page)).toBeFocused();
	await page.waitForTimeout(100);
	const cursor = page.locator("[data-slot=drawing-cursor]");
	await expect(cursor).toHaveCount(0);
	await expect(readout(page)).toHaveText("");
	await page.keyboard.press("ArrowRight");
	await expect(cursor).not.toHaveCount(0);
	const partners = async () => {
		await page.getByRole("button", { name: "More for the selection" }).click();
		return page.getByRole("menuitem", { name: /^Add the partners/ });
	};
	await goes(page, "3");
	await expect(await partners()).not.toHaveAttribute("aria-disabled", "true");
	await page.keyboard.press("Escape");
	await goes(page, "Stem 1");
	await expect(await partners()).toHaveCount(0);
	await page.keyboard.press("Escape");
	// Without a file of its structure it is its sequence and what was measured.
	await opens(page, "no2d,no3d");
	await expect(
		page.getByRole("application", { name: /sequence$/ }),
	).toBeVisible();
	await expect(page.locator("[data-view]")).toHaveCount(1);
});

test("the drawing fills its pane, and a button that cannot go on is greyed", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(drawing(page)).toBeVisible();
	const pane = await drawing(page).boundingBox();
	const [first, last] = await Promise.all(
		[7, 1].map((position) =>
			drawing(page)
				.locator(`circle[data-position="${position}"]`)
				.boundingBox(),
		),
	);
	if (!pane || !first || !last) throw new Error("no drawing");
	expect(last.y - first.y).toBeGreaterThan(pane.height * 0.4);
	const view = page.locator('[data-view="2D"]');
	const larger = view.getByRole("button", { name: "Zoom in" });
	await expect(larger).not.toHaveAttribute("aria-disabled");
	for (let i = 0; i < 2; i++) await larger.click();
	await expect(larger).toHaveAttribute("aria-disabled", "true");
	await view.getByRole("button", { name: "Zoom out" }).click();
	await expect(larger).not.toHaveAttribute("aria-disabled");
});

test("what touches a selected molecule has a quiet ring in the drawing", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await goes(page, "BNZ");
	const touched = drawing(page).locator("[data-slot=touched]");
	await expect(touched).toHaveCount(1);
	// It is told once, and not as the selection too.
	await expect(selection(page)).toHaveClass(/sr-only/);
	await expect(readout(page)).toContainText(
		"BNZ 201 in chain A · G1 (101) 3.4 Å",
	);
	await page.keyboard.press("Escape");
	await expect(touched).toHaveCount(0);
});

test("one line tells what is selected and what the person is on, and nothing twice", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(drawing(page)).toBeVisible();
	const bar = page.locator("[data-slot=selection-bar]");
	const height = (await bar.boundingBox())?.height;
	expect(height).toBeLessThanOrEqual(33);
	const isSeen = () =>
		selection(page).evaluate((one) => !one.classList.contains("sr-only"));
	await goes(page, "5");
	await expect(readout(page)).toContainText("C5 · paired with G10");
	await expect(selection(page)).toHaveText("C5 of HP-001");
	expect(await isSeen()).toBe(false);
	// The pointer is on another base: then the line says which one is selected.
	await drawing(page).locator('circle[data-position="8"]').hover();
	await expect(readout(page)).toContainText("A8");
	expect(await isSeen()).toBe(true);
	await goes(page, "Stem 1");
	await expect(selection(page)).toContainText("Stem 1");
	expect(await isSeen()).toBe(true);
	expect((await bar.boundingBox())?.height).toBe(height);
	// Where there is no room for both, what is selected stays, but for a word on why a key did nothing.
	await page.setViewportSize({ width: 360, height: 812 });
	const isInSight = async (one: Locator) => {
		const [line, all] = [await one.boundingBox(), await bar.boundingBox()];
		return line !== null && all !== null && line.y < all.y + 20;
	};
	await page.keyboard.press("End");
	await expect(readout(page)).toContainText("C14");
	await expect.poll(() => isInSight(selection(page))).toBe(true);
	await page.keyboard.press("ArrowRight");
	await expect(readout(page)).toHaveText("C14 is the last base");
	expect(await isInSight(readout(page))).toBe(true);
});

test("Go to moves no drawing that is seen whole", async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 732 });
	await opens(page, "ok");
	await expect(drawing(page)).toBeVisible();
	const place = () =>
		drawing(page).locator('circle[data-position="1"]').boundingBox();
	const was = await place();
	await goes(page, "5");
	await expect(readout(page)).toContainText("C5");
	expect(await place()).toEqual(was);
});

test("in a small window nothing leaves it, and the notes wait behind one button", async ({
	page,
}) => {
	for (const width of [320, 360, 480]) {
		await page.setViewportSize({ width, height: 812 });
		await opens(page, "ok");
		await expect(drawing(page)).toBeVisible();
		// Only the model has it: it opens for it.
		await goes(page, "BNZ");
		await expect(model(page)).toBeVisible();
		await expect(readout(page)).toContainText("BNZ 201 in chain A");
		for (const name of ["Go to…", "Keys", "Clear", /^Select 1 nt/]) {
			const box = await page.getByRole("button", { name }).boundingBox();
			expect((box?.x ?? 0) + (box?.width ?? 9999)).toBeLessThanOrEqual(width);
			expect(box?.x).toBeGreaterThanOrEqual(0);
		}
	}
	await page.setViewportSize({ width: 760, height: 732 });
	await opens(page, "doubts");
	await expect(model(page)).toBeVisible();
	await goes(page, "Stem 1");
	const notes = solid(page).locator("[data-slot=note]:not(.sr-only)");
	await expect(notes).toHaveCount(0);
	const folded = solid(page).getByRole("button", { name: "3 notes" });
	await folded.focus();
	await page.keyboard.press("Enter");
	const list = page.getByRole("dialog", { name: "Notes" });
	await expect(list.locator("[data-slot=note]")).toHaveCount(3);
	await list.getByRole("button", { name: /^MG 202/ }).press("Enter");
	await expect(list).toHaveCount(0);
	await expect(readout(page)).toContainText("MG 202 in chain B");
	await expect(model(page)).toBeFocused();
});

test("bases that the model has nowhere are faint in the drawing, and at an end it is written that they are missing", async ({
	page,
}) => {
	const strength = (position: number) =>
		drawing(page)
			.locator(`circle[data-position="${position}"]`)
			.evaluate((at) => {
				let all = 1;
				for (let one: Element | null = at; one; one = one.parentElement)
					all *= Number(getComputedStyle(one).opacity);
				return all;
			});
	await opens(page, "short");
	await expect(model(page)).toBeVisible();
	for (const position of [13, 14])
		expect(await strength(position), `${position}`).toBeLessThan(0.6);
	// One chain has these.
	for (const position of [7, 8, 12])
		expect(await strength(position), `${position}`).toBe(1);
	const goes = async (text: string) => {
		await page.getByRole("button", { name: "Go to…" }).click();
		await page.keyboard.type(text);
		await page.keyboard.press("Enter");
	};
	const lacks = page.locator("[data-slot=note]").filter({ hasText: /^Not in/ });
	await goes("12-14");
	await expect(lacks).toHaveText(/^Not in the model: 13–14/);
	await expect(lacks).not.toHaveClass(/sr-only/);
	// Between two others the words "7–8 missing" stand in the model.
	await goes("6-9");
	await expect(lacks).toHaveText(/^Not in chain A: 7–8/);
	await expect(lacks).toHaveClass(/sr-only/);
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	expect(await strength(13)).toBe(1);
	// Where nothing of the file is the record none of it is missing either.
	await opens(page, "nochains");
	await expect(model(page)).toBeVisible();
	expect(await strength(13)).toBe(1);
});

test("pairs that the model does not make are something to check, wherever that is told", async ({
	page,
}) => {
	await opens(page, "apart");
	await expect(model(page)).toBeVisible();
	const isFar = /^Far apart in chains? [AB]/;
	const note = page.locator("[data-slot=note]").filter({ hasText: isFar });
	await expect(note.first()).toBeVisible();
	await expect(note.first().locator(".text-warning")).toHaveCount(1);
	const name = fileOver(page, "3D");
	await expect(name).toHaveAccessibleName(`hairpin.pdb${CHECK}`);
	await name.click();
	const [first] = await about(page).getByRole("listitem").allTextContents();
	expect(first).toMatch(isFar);
	await page.keyboard.press("Escape");
	const three = page
		.getByRole("group", { name: "Views" })
		.getByRole("button", { name: /^3D/ });
	await three.click();
	await expect(solid(page)).toHaveCount(0);
	await expect(three).toHaveAccessibleName(`3D${CHECK}`);
	// So has a file that could not be read.
	await opens(page, "missing3d");
	await expect(solid(page)).toContainText(
		"The file is missing or cannot be read.",
	);
	await three.click();
	await expect(three).toHaveAccessibleName(`3D${CHECK}`);
});

test("what the signs of a model on a drawing mean is in the list of the keys, where there is a model", async ({
	page,
}) => {
	const keys = page.getByRole("dialog", { name: "Keys" });
	await opens(page, "ok");
	await expect(model(page)).toBeVisible();
	await page.getByRole("button", { name: "Keys" }).click();
	await expect(keys).toContainText("Triangle on a base");
	await expect(keys).toContainText("Faint base");
	await opens(page, "ok,no3d");
	await expect(drawing(page)).toBeVisible();
	await page.getByRole("button", { name: "Keys" }).click();
	await expect(keys).toContainText("Dot on a pair");
	await expect(keys).not.toContainText("Triangle on a base");
});
