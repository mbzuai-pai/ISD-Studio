// What the file of a model has besides the record is selected like the record, and says how near it is; and so do two bases
// (docs/design/workspace-interaction.md, section 13, "3D").
import { expect, type Page, test } from "@playwright/test";
import {
	firstTurn,
	fitted,
	onPane,
	radiusOf,
} from "../src/viewers/model/camera";
import { boundOf } from "../src/viewers/model/dev/made";
import { mean, residuesOf, type Vec } from "../src/viewers/model/model";
import { middleOf, stacksOf } from "../src/viewers/model/shape";
import { RECORDS } from "../src/viewers/structure/dev/records";
import { DEV } from "./components-page";

test.use({ baseURL: DEV, viewport: { width: 1200, height: 640 } });
// GitHub's machine has no graphics card: there each picture of the model takes its processor a good part of a second.
test.describe.configure({ timeout: process.env.CI ? 180_000 : 30_000 });
const MOD = process.platform === "darwin" ? "Meta" : "Control";

const inModel = (page: Page) => page.locator("section[aria-label='3D model']");
const model = (page: Page) =>
	page.getByRole("application", { name: /3D model$/ });
const table = (page: Page) => page.getByRole("grid", { name: /^Residues of/ });
const drawing = (page: Page) =>
	page.getByRole("application", { name: /secondary structure$/ });
const readout = (page: Page) => page.locator("[data-slot=readout]");
const selection = (page: Page) => page.locator("[data-slot=selection]");
const copies = (page: Page) => page.locator("[data-slot=copies]");
const said = (page: Page) => page.locator("[aria-live=polite].sr-only");
const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
/** The lines from atom to atom, and what stands on them. */
const lines = (page: Page) => inModel(page).locator("[data-slot=measure]");
const lengths = (page: Page) => inModel(page).locator("[data-slot=measured]");
const note = (page: Page) => page.locator("[data-slot=note]");
const label = (page: Page, text: string) =>
	inModel(page).locator("[data-label]", { hasText: text });

const BNZ =
	"BNZ 201 in chain L · within 4 Å in chain A: A21 3.3 Å (its C5 to BNZ C5) and C22 3.4 Å (its C4 to BNZ C2), 121 and 122 in the file";
const MG =
	"MG 202 in chain L · within 4 Å in chain A: A33 2.1 Å (its C1′) and A32 3.7 Å (its O3′), 133 and 132 in the file";
const TWICE = " · double click brings it to the middle";

/** Of a complex where a small molecule, an ion and a protein touch the first copy of the RNA. */
async function opens(page: Page, kind = "bound") {
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.goto(`/?structure=RNA-001&model=${kind}`);
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await expect(inModel(page).locator("[data-label]").first()).toBeVisible();
	await model(page).focus();
}
async function goesTo(page: Page, text: string) {
	await page.keyboard.press("g");
	await page.keyboard.press(`${MOD}+a`);
	await page.keyboard.type(text);
	await page.keyboard.press("Enter");
}
/** Hides a part of the file, or shows it again. */
async function hides(page: Page, name: RegExp) {
	const parts = page.getByRole("button", { name: /^Parts/ });
	await parts.click();
	await page.getByRole("menuitemcheckbox", { name }).click();
	await page.keyboard.press("Escape");
	await expect(parts).toBeFocused();
}
async function shows(page: Page, from: string, to: string) {
	await button(page, `Shown as: ${from}`).click();
	await page.getByRole("menuitemradio", { name: to }).click();
	await expect(button(page, `Shown as: ${to}`)).toBeVisible();
	await expect(page.getByRole("menu")).toHaveCount(0);
}
async function presses(
	page: Page,
	text: string,
	modifiers: "ControlOrMeta"[] = [],
) {
	// The words are placed anew once the model stands still.
	await page.waitForTimeout(250);
	const box = await label(page, text).first().boundingBox();
	if (!box) throw new Error(`${text} is not there`);
	if (modifiers.length > 0) await page.keyboard.down(MOD);
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	if (modifiers.length > 0) await page.keyboard.up(MOD);
}

/** Where a base is in one copy while nothing has been turned: the same as the view works out. */
async function placeOf(page: Page, chain: string, position: number) {
	const record = RECORDS["RNA-001"];
	const { model: whole, positions } = boundOf(record);
	const residues = residuesOf(whole);
	const points = residues.flatMap(({ atoms }) =>
		atoms.map(({ x, y, z }): Vec => [x, y, z]),
	);
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	const radius = radiusOf(points, mean(points));
	const turn = firstTurn(points, stacksOf(residues));
	const camera = fitted(points, turn, box, radius);
	const own = new Set(whole.chains.find(({ id }) => id === chain)?.residues);
	const residue = residues.find(
		(one, i) => own.has(one) && positions[i] === position,
	);
	if (!residue) throw new Error(`${position} is not in chain ${chain}`);
	const { x, y } = onPane(camera, box, radius, middleOf(residue));
	return { x: box.x + x, y: box.y + y };
}

test("a small molecule is selected with a click, and says which bases it touches", async ({
	page,
}) => {
	await opens(page);
	await expect(lines(page)).toHaveCount(0);
	await presses(page, "BNZ");
	await expect(readout(page)).toHaveText(BNZ + TWICE);
	await expect(said(page)).toHaveText(BNZ + TWICE);
	await expect(selection(page)).toHaveText("BNZ 201 in chain L");
	await expect(lines(page)).toHaveCount(2);
	// What it touches has its name.
	await expect(label(page, "A21")).toHaveCount(1);
	await expect(label(page, "C22")).toHaveCount(1);
	// Another one is selected in its place.
	await presses(page, "MG");
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	await expect(readout(page)).toHaveText(MG + TWICE);
	// A click on a base, too; and a step back leads to what was selected before.
	await drawing(page).getByText("Stem 2", { exact: true }).click();
	await expect(selection(page)).toContainText("Stem 2 of RNA-001");
	await expect(selection(page)).not.toContainText("MG");
	await expect(lines(page)).toHaveCount(0);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("BNZ 201 in chain L");
	await page.keyboard.press(`Shift+${MOD}+z`);
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	await expect(lines(page)).toHaveCount(2);
	await model(page).focus();
	await page.keyboard.press("Escape");
	await expect(selection(page)).not.toContainText("MG");
	await expect(lines(page)).toHaveCount(0);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("MG 202 in chain L");
});

test("with ⌘ it is selected beside the bases, and with a second press no more", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "45");
	await expect(selection(page)).toHaveText("1 nt of RNA-001 (45)");
	await page.keyboard.press("0");
	await presses(page, "BNZ", ["ControlOrMeta"]);
	await expect(selection(page)).toHaveText(
		"BNZ 201 in chain L and 1 nt of RNA-001 (45)",
	);
	// To what it touches, and to the base that is selected.
	await expect(lines(page)).toHaveCount(3);
	await expect(note(page)).toHaveText(
		"C45 in chain A to BNZ 201: 76.0 Å between the nearest atoms, P and C5",
	);
	await presses(page, "BNZ", ["ControlOrMeta"]);
	await expect(selection(page)).toHaveText("1 nt of RNA-001 (45)");
	await expect(said(page)).toHaveText(
		"BNZ 201 in chain L is not selected any more",
	);
	await expect(lines(page)).toHaveCount(0);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toContainText("BNZ 201 in chain L and ");
	// Space adds a base, and Enter is this base alone.
	await model(page).focus();
	await page.keyboard.press("Home");
	await page.keyboard.press("Space");
	await expect(selection(page)).toHaveText(
		"BNZ 201 in chain L and 2 nt of RNA-001: 1 and 45",
	);
	await page.keyboard.press("Enter");
	await expect(selection(page)).toHaveText("1 nt of RNA-001 (1)");
});

test("the bases that it touches are one press away, in the copy where they are", async ({
	page,
}) => {
	await opens(page);
	await presses(page, "Chain P");
	await expect(readout(page)).toHaveText(
		`Chain P · LEU 4, ASP 7 and GLY 8 are within 4 Å of C40, C41 and U39 in chain A, the nearest LEU 4 O to C40 C5′, 2.9 Å${TWICE}`,
	);
	await button(page, "Select 3 nt within 4 Å").click();
	await expect(selection(page)).toHaveText(
		"Chain P and 3 nt of RNA-001 (39–41)",
	);
	await expect(copies(page)).toHaveText("measured in chain A");
	await expect(button(page, "Select 3 nt within 4 Å")).toHaveCount(0);
	await expect(lines(page)).toHaveCount(3);
	// To look at the other copy does not make them the bases of that one, which the protein does not touch.
	await button(page, "Zoom to selection").click();
	await button(page, "Chain A · Go to chain B").click();
	await expect(button(page, "Chain B · Go to chain A")).toBeVisible();
	await expect(copies(page)).toHaveText("measured in chain A");
	// What touches nothing is measured to the nearest base, and there is nothing to select.
	await opens(page, "complex");
	await presses(page, "MG");
	await expect(lines(page)).toHaveCount(1);
	await expect(lengths(page)).toHaveText("A24 (N1) 18.6 Å");
	await expect(
		page.getByRole("button", { name: /^Select .* within/ }),
	).toHaveCount(0);
});

test("Go to leads to it by its name, and comes close enough to read the distances", async ({
	page,
}) => {
	await opens(page);
	const pane = await model(page).boundingBox();
	if (!pane) throw new Error("there is no model");
	for (const [asked, name, text] of [
		["BNZ", "BNZ", BNZ],
		["L:202", "MG", MG],
	]) {
		await goesTo(page, asked);
		await expect(readout(page)).toHaveText(text);
		await page.waitForTimeout(300);
		const box = await label(page, name).boundingBox();
		if (!box) throw new Error(`${name} is not there`);
		expect(
			Math.hypot(
				box.x + box.width / 2 - pane.x - pane.width / 2,
				box.y + box.height / 2 - pane.y - pane.height / 2,
			),
			asked,
		).toBeLessThan(110);
		// Each distance can be read: there is a number on every line, none on another.
		const boxes = await lengths(page)
			.locator("text")
			.evaluateAll((all) =>
				all.map((one) => {
					const { x, y, width, height } = one.getBoundingClientRect();
					return { x, y, width, height };
				}),
			);
		expect(boxes).toHaveLength(2);
		const [a, b] = boxes;
		expect(
			a.x >= b.x + b.width ||
				b.x >= a.x + a.width ||
				a.y >= b.y + b.height ||
				b.y >= a.y + a.height,
		).toBe(true);
		// So near that a contact of 3 Å is a line and not a dot; one of the two may point at the person.
		const long = await lines(page)
			.locator("line")
			.evaluateAll((all) =>
				all.map((line) => {
					const { width, height } = line.getBoundingClientRect();
					return Math.hypot(width, height);
				}),
			);
		expect(Math.max(...long)).toBeGreaterThan(20);
	}
	await goesTo(page, "P:3-7");
	await expect(selection(page)).toHaveText("3–7 of chain P");
	// What is not there is said in the field, and nothing changes.
	await goesTo(page, "MG in chain A");
	const field = page.getByRole("textbox", { name: "Go to" });
	await expect(field).toHaveAccessibleDescription(
		"Chain A has no MG: there is MG 202 in chain L",
	);
	await page.keyboard.press("Escape");
	await expect(selection(page)).toHaveText("3–7 of chain P");
	// What is hidden is shown again.
	const parts = page.getByRole("button", { name: /^Parts/ });
	await parts.click();
	await page.getByRole("menuitemcheckbox", { name: /^BNZ/ }).click();
	await page.keyboard.press("Escape");
	await expect(parts).toBeFocused();
	await expect(label(page, "BNZ")).toHaveCount(0);
	await goesTo(page, "bnz");
	await expect(readout(page)).toHaveText(`BNZ is shown again · ${BNZ}`);
	await expect(label(page, "BNZ")).toHaveCount(1);
});

test("a selected molecule that is hidden is said to be hidden, and has no lines", async ({
	page,
}) => {
	await opens(page);
	await presses(page, "MG");
	const parts = page.getByRole("button", { name: /^Parts/ });
	await parts.click();
	await page.getByRole("menuitemcheckbox", { name: /^MG/ }).click();
	await page.keyboard.press("Escape");
	await expect(parts).toBeFocused();
	await expect(lines(page)).toHaveCount(0);
	await expect(
		page.getByRole("button", { name: /^Select .* within/ }),
	).toHaveCount(0);
	// Whatever was said of the menu, the line tells of what is selected after that.
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	await expect(readout(page)).toHaveText("MG 202 in chain L · hidden");
	await parts.click();
	await page.getByRole("menuitemcheckbox", { name: /^MG/ }).click();
	await page.keyboard.press("Escape");
	await expect(parts).toBeFocused();
	await expect(lines(page)).toHaveCount(2);
	await expect(readout(page)).toHaveText(MG);
	// To hide something is a step like any other.
	await page.keyboard.press(`${MOD}+z`);
	await expect(lines(page)).toHaveCount(0);
	await expect(said(page)).toContainText("MG is hidden again");
	await page.keyboard.press(`${MOD}+z`);
	await expect(lines(page)).toHaveCount(2);
	await expect(readout(page)).toHaveText("MG is shown again");
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	await page.keyboard.press(`Shift+${MOD}+z`);
	await expect(label(page, "MG")).toHaveCount(0);
});

test("from one ligand to another it is measured too", async ({ page }) => {
	await opens(page);
	await presses(page, "BNZ");
	await presses(page, "MG", ["ControlOrMeta"]);
	await expect(selection(page)).toHaveText("BNZ 201 and MG 202 in chain L");
	await expect(readout(page)).toHaveText(
		`BNZ 201 and MG 202 in chain L · 44.6 Å between the nearest atoms, C6 and MG${TWICE}`,
	);
	await expect(note(page)).toHaveText(
		"BNZ 201 to MG 202: 44.6 Å between the nearest atoms, C6 and MG",
	);
	// To two bases each, and from one to the other.
	await expect(lines(page)).toHaveCount(5);
	await expect(lengths(page).filter({ hasText: /^44\.6 Å$/ })).toHaveCount(1);
	// With a second press one of them is selected no more, and the other stays.
	await presses(page, "BNZ", ["ControlOrMeta"]);
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	await expect(lines(page)).toHaveCount(2);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("BNZ 201 and MG 202 in chain L");
	// Without the key it is this one alone.
	await presses(page, "BNZ");
	await expect(selection(page)).toHaveText("BNZ 201 in chain L");
	// Where neither touches the RNA no line runs on to a base.
	await opens(page, "complex");
	await presses(page, "BNZ");
	await presses(page, "MG", ["ControlOrMeta"]);
	await expect(lines(page)).toHaveCount(1);
});

test("what is selected with a ligand is shown with it, in the copy where it is measured", async ({
	page,
}) => {
	await opens(page);
	await presses(page, "BNZ");
	await page.keyboard.down(MOD);
	await drawing(page)
		.locator("[data-base='32'], [data-position='32']")
		.first()
		.click({ force: true });
	await page.keyboard.up(MOD);
	await expect(selection(page)).toHaveText(
		"BNZ 201 in chain L and 1 nt of RNA-001 (32)",
	);
	await button(page, "Zoom to selection").click();
	await expect(button(page, "Chain A · Go to chain B")).toBeVisible();
	await page.waitForTimeout(300);
	for (const text of ["BNZ", "A32"])
		await expect(label(page, text)).toHaveCount(1);
	await expect(lengths(page).filter({ hasText: /^A32 / })).toHaveCount(1);
	// A base that was asked for by its name is selected alone, as after a click.
	await goesTo(page, "50");
	await expect(selection(page)).toHaveText("1 nt of RNA-001 (50)");
});

test("the line tells of the ligand until the person goes on from a base", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "33");
	await goesTo(page, "BNZ");
	await expect(readout(page)).toHaveText(BNZ);
	// They are on no base: neither view marks one.
	const rings = page.locator("[data-slot=drawing-cursor]");
	await expect(rings).toHaveCount(0);
	await page.keyboard.press("ArrowRight");
	// The keys go on from the base that it touches most closely, and not from where the person was before.
	await expect(readout(page)).toHaveText(/^C22 /);
	await expect(rings).not.toHaveCount(0);
	await expect(selection(page)).toHaveText("BNZ 201 in chain L");
	// A step back to it tells of it again.
	await goesTo(page, "20");
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("BNZ 201 in chain L");
	await expect(readout(page)).toHaveText(BNZ);
});

test("between two bases there is the distance, in each copy or in this one", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "20, 45");
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 20 and 45");
	await expect(note(page)).toHaveText(
		/^A20 to C45: 62\.1 Å in chains A and B between the nearest atoms, P and P$/,
	);
	await expect(lines(page)).toHaveCount(2);
	await goesTo(page, "B:120, 45");
	await expect(note(page)).toHaveText(
		/^A20 to C45: 62\.1 Å in chain B between the nearest atoms, P and P$/,
	);
	await expect(lines(page)).toHaveCount(1);
	// Of three there is none.
	await page.keyboard.press("Home");
	await page.keyboard.press("Space");
	await expect(lines(page)).toHaveCount(0);
	await expect(note(page)).toHaveCount(0);
});

test("from a base in one copy to one in another there is one distance, with the pointer and by name", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await opens(page);
	const from = await placeOf(page, "B", 45);
	const to = await placeOf(page, "A", 62);
	await page.mouse.move(from.x, from.y);
	await expect(readout(page)).toContainText("145 in chain B");
	await page.mouse.click(from.x, from.y);
	await expect(lines(page)).toHaveCount(0);
	await page.mouse.move(to.x, to.y);
	await expect(readout(page)).toContainText("162 in chain A");
	await page.keyboard.down(MOD);
	await page.mouse.click(to.x, to.y);
	await page.keyboard.up(MOD);
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 45 and 62");
	const across =
		/^C45 in chain B to [ACGU]62 in chain A: \d+\.\d Å between the nearest atoms, /;
	await expect(note(page)).toHaveText(across);
	await expect(lines(page)).toHaveCount(1);
	const text = (await note(page).textContent()) ?? "";
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
	await button(page, "Copy").click();
	await page
		.getByRole("menuitem", { name: "Distances for a spreadsheet" })
		.click();
	await expect
		.poll(clipboard)
		.toMatch(/\tC45\tB\t145\t\S+\t[ACGU]62\tA\t162\t/);
	// Both ends are in view, close up.
	await model(page).focus();
	await page.keyboard.press("t");
	await expect(lengths(page)).toHaveCount(1);
	await expect(lengths(page)).toBeInViewport();
	// Both are there: nothing of what was asked for is out of the pane, or in another copy.
	await page.waitForTimeout(400);
	await expect(
		inModel(page).getByRole("button", { name: /Go to|Turn to|Zoom to/ }),
	).toHaveCount(0);
	await expect(copies(page)).toHaveText("45 in chain B, 62 in chain A");
	// A step back and one on, and it is the same distance.
	await page.keyboard.press(`${MOD}+z`);
	await expect(lines(page)).toHaveCount(0);
	await page.keyboard.press(`Shift+${MOD}+z`);
	await expect(note(page)).toHaveText(text);
	// By name, and without a copy it is asked in each of them again.
	await goesTo(page, "45, 62");
	await expect(note(page)).toContainText("in chains A and B");
	await goesTo(page, "B:145, A:162");
	await expect(note(page)).toHaveText(text);
});

test("the atoms have the colours of their elements where the person asks for it", async ({
	page,
}) => {
	await opens(page);
	const legend = page.locator("[data-slot=legend]");
	const colours = page.getByRole("button", { name: /^Colour by/ });
	const picks = async (name: string | RegExp) => {
		await colours.click();
		await page.getByRole("menuitemradio", { name }).click();
		await expect(page.getByRole("menu")).toHaveCount(0);
	};
	await expect(legend).toContainText("SHAPE");
	await picks("Element");
	await expect(colours).toHaveText(/Element/);
	await expect(button(page, "Shown as: Sticks")).toBeVisible();
	await expect(legend).toHaveText("CNOPmetal");
	// No colour is none, also of the atoms.
	const canvas = model(page).locator("canvas");
	const colourful = () =>
		canvas.evaluate((at: HTMLCanvasElement) => {
			const small = document.createElement("canvas");
			[small.width, small.height] = [at.width, at.height];
			const on = small.getContext("2d");
			on?.drawImage(at, 0, 0);
			const { data = [] } = on?.getImageData(0, 0, at.width, at.height) ?? {};
			let count = 0;
			for (let i = 0; i < data.length; i += 4)
				if (
					Math.max(data[i], data[i + 1], data[i + 2]) -
						Math.min(data[i], data[i + 1], data[i + 2]) >
					60
				)
					count += 1;
			return count;
		});
	await expect.poll(colourful).toBeGreaterThan(4000);
	const before = await colourful();
	// It was a ribbon before, and is one again once another colour is chosen; but whoever has chosen sticks keeps them.
	await picks("Element");
	await picks("No colour");
	await expect(button(page, "Shown as: Ribbon")).toBeVisible();
	await shows(page, "Ribbon", "Sticks");
	await expect(legend).toHaveCount(0);
	await expect.poll(colourful).toBeLessThan(before / 4);
	// Nor has what is measured, which is drawn atom by atom.
	const without = await colourful();
	await goesTo(page, "BNZ");
	await expect(lines(page)).toHaveCount(2);
	await page.waitForTimeout(400);
	const chosen = await colourful();
	await page.keyboard.press("Escape");
	await page.keyboard.press("0");
	expect(chosen).toBeLessThanOrEqual(without + 400);
	await picks("Element");
	await expect(legend).toHaveText("CNOPmetal");
	await picks(/^SHAPE(?! minus)/);
	await expect(button(page, "Shown as: Sticks")).toBeVisible();
	await picks("Element");
	// A ribbon has no atoms: where the colours are is said.
	await shows(page, "Sticks", "Ribbon");
	await expect(legend).toHaveCount(0);
	await expect(page.getByText("Sticks show the elements")).toBeVisible();
	// With the pointer the person goes on in the model, whose keys are of use then; with the keys at the button.
	await expect(model(page)).toBeFocused();
	await colours.click();
	await page.getByRole("menuitemradio", { name: "No colour" }).click();
	await expect(model(page)).toBeFocused();
	await colours.focus();
	await page.keyboard.press("Enter");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(colours).toBeFocused();
	// Without the model there are no atoms to colour, and the menu says so.
	await picks("Element");
	await button(page, "3D").click();
	await expect(colours).toHaveText(/none/);
	await colours.click();
	await expect(
		page.getByRole("menuitemradio", { name: "Element" }),
	).toContainText("Only the 3D model shows atoms");
	// A record without tracks has them from the start, and nobody has asked for them.
	await page.goto("/?structure=RNA-001&model=bound&tracks=none");
	await expect(model(page)).toBeVisible();
	await expect(button(page, "Shown as: Ribbon")).toBeVisible();
	await expect(page.getByText("Sticks show the elements")).toHaveCount(0);
	await shows(page, "Ribbon", "Sticks");
	await expect(legend).toHaveText("CNOPmetal");
});

test("the distances are copied for a spreadsheet", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
	const first = [
		"Record\tFrom\tFrom chain\tFrom number in the file\tFrom atom\tTo\tTo chain\tTo number in the file\tTo atom\tÅ\tMeasured",
		"RNA-001\tA21\tA\t121\tC5\tBNZ\tL\t201\tC5\t3.32\twithin 4 Å, nearest atoms",
		"RNA-001\tC22\tA\t122\tC4\tBNZ\tL\t201\tC2\t3.39\twithin 4 Å, nearest atoms",
	].join("\n");
	await opens(page);
	await goesTo(page, "BNZ");
	await expect(readout(page)).toHaveText(BNZ);
	// It has no sequence that could be copied.
	await page.keyboard.press(`${MOD}+c`);
	await expect.poll(clipboard).toContain(first);
	const all = await clipboard();
	// The same key copies the same while the ligand is selected, whatever else is; the bases are in the menu.
	await page.evaluate(() => navigator.clipboard.writeText(""));
	await button(page, "Select 2 nt within 4 Å").click();
	await model(page).focus();
	await page.keyboard.press(`${MOD}+c`);
	await expect.poll(clipboard).toBe(all);
	const copy = async (name: string) => {
		await button(page, "Copy").click();
		await page.getByRole("menuitem", { name }).click();
	};
	await copy("Sequence");
	await expect.poll(clipboard).toBe("AC");
	// Between two bases it is one more line of such a table.
	await goesTo(page, "B:120, 45");
	await copy("Distances for a spreadsheet");
	await expect
		.poll(clipboard)
		.toMatch(
			/\tA20\tB\t120\tP\tC45\tB\t145\tP\t62\.\d\d\tnearest atoms\n.*\tA20\tB\t120\tC1'\tC45\tB\t145\tC1'\t\d+\.\d\d\tC1′ to C1′$/,
		);
	// Where nothing touches it the nearest base is copied: never is something older left there without a word.
	await goesTo(page, "P:10");
	await page.keyboard.press(`${MOD}+c`);
	await expect.poll(clipboard).toMatch(/\tARG\tP\t10\t/);
	await page.keyboard.press("Escape");
	await page.keyboard.press(`${MOD}+c`);
	await expect(readout(page)).toHaveText(
		"Nothing was copied: nothing is selected",
	);
});

test("in the table it is a row like any other, and what touches a base has a column", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1700, height: 640 });
	await opens(page);
	await goesTo(page, "BNZ");
	await shows(page, "Ribbon", "Table");
	const rows = table(page);
	// It opens at what is selected.
	const bnz = rows.getByRole("row", { name: /BNZ/ }).last();
	await expect(bnz).toBeInViewport();
	await expect(bnz).toHaveAttribute("aria-selected", "true");
	await expect(bnz).toContainText("A21 (3.3), C22 (3.4)");
	await expect(rows.getByRole("columnheader").last()).toHaveText("Within 4 Å");
	await rows.focus();
	await page.keyboard.press("ArrowDown");
	await expect(readout(page)).toHaveText(/^MG 202 in chain L · /);
	await page.keyboard.press("Enter");
	await expect(selection(page)).toHaveText("MG 202 in chain L");
	// A double click does nothing here, and is not offered.
	await expect(said(page)).toHaveText(MG);
	await page.keyboard.press("Home");
	await page.keyboard.press("Space");
	await expect(selection(page)).toHaveText(
		"MG 202 in chain L and 1 nt of RNA-001 (1)",
	);
	await page.keyboard.press(`${MOD}+z`);
	await page.keyboard.press("t");
	await expect(rows.getByRole("row", { name: /^\s*L\s*202/ })).toBeInViewport();
	// A range goes over bases only.
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("Shift+ArrowUp");
	await expect(said(page)).toHaveText(
		/ is not part of RNA-001: a range goes from base to base$/,
	);
	// Go to leads to the row, whichever the person was on.
	await page.keyboard.press("Home");
	await goesTo(page, "BNZ");
	await page.keyboard.press("ArrowDown");
	await expect(readout(page)).toHaveText(/^MG 202 in chain L · /);
	await goesTo(page, "A:121");
	await expect(
		rows.locator("[role=row][data-position='21']").first(),
	).toContainText("BNZ 201 (3.3)");
	// Where there is no room the column is not there, but the line below still says it.
	await page.setViewportSize({ width: 900, height: 640 });
	await expect(rows.getByText("Within 4 Å")).toBeHidden();
	await expect(readout(page)).toHaveText(/ · 3\.3 Å from BNZ 201$/);
	await goesTo(page, "BNZ");
	// Its own row has what it touches at every width, once.
	for (const width of [900, 1100, 1700]) {
		await page.setViewportSize({ width, height: 640 });
		// Before the page has this size it is still right.
		await page.waitForTimeout(200);
		await expect(
			rows
				.getByRole("row", { name: /BNZ/ })
				.last()
				.getByText("A21 (3.3), C22 (3.4)")
				.filter({ visible: true }),
			`${width}`,
		).toHaveCount(1);
	}
	// And of a model with nothing beside the record there is none at all.
	await page.setViewportSize({ width: 1700, height: 640 });
	await opens(page, "complex");
	await shows(page, "Ribbon", "Table");
	await expect(rows.getByText("Within 4 Å")).toHaveCount(0);
});

test("the name that was pressed stays under the pointer", async ({ page }) => {
	for (const kind of ["complex", "bound"])
		for (const name of ["Chain P", "BNZ", "MG"]) {
			await opens(page, kind);
			await drawing(page).getByText("Stem 2", { exact: true }).click();
			await page.waitForTimeout(300);
			const before = await label(page, name).boundingBox();
			await presses(page, name);
			await expect(selection(page)).toContainText(name);
			await page.waitForTimeout(300);
			const after = await label(page, name).boundingBox();
			expect(
				Math.hypot(
					(after?.x ?? 0) - (before?.x ?? 0),
					(after?.y ?? 0) - (before?.y ?? 0),
				),
				`${name} of ${kind}`,
			).toBeLessThan(5);
		}
});

test("a distance goes with its line, also where two of them have the same length", async ({
	page,
}) => {
	const errors: string[] = [];
	page.on("console", (one) => {
		if (one.type() === "error") errors.push(one.text());
	});
	await opens(page);
	// In both copies it is the same.
	await goesTo(page, "20, 45");
	await expect(lengths(page)).toHaveText(["62.1 Å", "62.1 Å"]);
	await goesTo(page, "BNZ");
	await expect(lengths(page)).toHaveText(["A21 (C5) 3.3 Å", "C22 (C4) 3.4 Å"]);
	await goesTo(page, "20, 45");
	await goesTo(page, "3");
	await expect(lines(page)).toHaveCount(0);
	await expect(lengths(page)).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("a loop that is selected tells what touches it, and leads there, also where that is hidden", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "Hairpin loop 1");
	const beside = "BNZ 201 within 4 Å: 3.3 Å from A21 in chain A";
	await expect(button(page, beside)).toBeVisible();
	await expect(said(page)).toContainText(beside);
	await button(page, beside).click();
	await expect(readout(page)).toHaveText(BNZ);
	await expect(selection(page)).toHaveText("BNZ 201 in chain L");
	// What is hidden still touches: that is said, and it is shown again for who goes there.
	await page.getByRole("button", { name: /^Parts/ }).click();
	await page.getByRole("menuitemcheckbox", { name: /BNZ/ }).click();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("button", { name: /^Parts/ })).toBeFocused();
	await goesTo(page, "Hairpin loop 1");
	await expect(button(page, `${beside} · hidden`)).toBeVisible();
	await shows(page, "Ribbon", "Table");
	await expect(page.locator("[data-slot=table-note]")).toContainText(
		"What is hidden is left out.",
	);
	await shows(page, "Table", "Ribbon");
	await button(page, `${beside} · hidden`).click();
	await expect(readout(page)).toHaveText(`BNZ is shown again · ${BNZ}`);
	// A single base that is seen with it says so itself.
	await goesTo(page, "A:121");
	await expect(readout(page)).toContainText("3.3 Å from BNZ 201");
	await expect(note(page)).toHaveCount(0);
});

test("Go to takes a ligand and a base together, and a base beside a ligand is that of its copy", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "BNZ, 24");
	await expect(selection(page)).toHaveText(
		"BNZ 201 in chain L and 1 nt of RNA-001 (24)",
	);
	await expect(note(page)).toHaveText(
		"A24 in chain A to BNZ 201: 15.5 Å between the nearest atoms, P and C1",
	);
	await expect(said(page)).toContainText("A24 in chain A to BNZ 201: 15.5 Å");
	// Both ends are in sight.
	await page.waitForTimeout(400);
	await expect(lengths(page)).toHaveCount(3);
	await expect(
		inModel(page).getByRole("button", { name: /^Selection is/ }),
	).toHaveCount(0);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).not.toContainText("BNZ");
	await goesTo(page, "BNZ, MG");
	await expect(note(page)).toHaveText(
		"BNZ 201 to MG 202: 44.6 Å between the nearest atoms, C6 and MG",
	);
	// What was hidden is shown again, and that is said.
	await page.getByRole("button", { name: /^Parts/ }).click();
	await page.getByRole("menuitemcheckbox", { name: /BNZ/ }).click();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("button", { name: /^Parts/ })).toBeFocused();
	await goesTo(page, "BNZ, 24");
	await expect(said(page)).toContainText("BNZ is shown again");
	await expect(lengths(page)).toHaveCount(3);
	// Whoever was in the other copy before, and asks for a base that the ligand touches, means the one beside it.
	await goesTo(page, "B:130");
	await goesTo(page, "BNZ");
	await goesTo(page, "21");
	await expect(readout(page)).toContainText("121 in chain A");
});

test("of two bases in two copies one is taken out, and a third is added", async ({
	page,
}) => {
	await opens(page);
	const clicks = async (chain: string, position: number) => {
		const { x, y } = await placeOf(page, chain, position);
		await page.keyboard.down(MOD);
		await page.mouse.click(x, y);
		await page.keyboard.up(MOD);
		// Two presses at one place one after the other would be a double click.
		await page.waitForTimeout(600);
	};
	const first = await placeOf(page, "A", 62);
	await page.mouse.click(first.x, first.y);
	await expect(page.locator("[data-slot=hint]")).toHaveText(
		/ click another to measure$/,
	);
	await clicks("B", 62);
	await expect(lines(page)).toHaveCount(1);
	await expect(copies(page)).toHaveText("62 in chain A, 62 in chain B");
	await expect(page.locator("[data-slot=hint]")).toHaveCount(1);
	// The same base of the other copy stays.
	await clicks("B", 62);
	await expect(selection(page)).toHaveText("1 nt of RNA-001 (62)");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await expect(lines(page)).toHaveCount(0);
	await clicks("B", 45);
	await expect(copies(page)).toHaveText("62 in chain A, 45 in chain B");
	await expect(page.locator("[data-slot=hint]")).toHaveCount(0);
	// What is selected in the other copy is not taken out here: it is one more, and three have no distance.
	await clicks("B", 62);
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 45 and 62");
	await expect(copies(page)).toHaveText("in chains A and B");
});

test("an atom has its name under the pointer, and the ligand's place is that of its bases", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "BNZ");
	await page.waitForTimeout(400);
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	// The ring is in the middle, and nothing in the middle of the ring.
	const seen = new Set<string>();
	for (let i = 0; i < 24; i++) {
		const angle = (i / 24) * 2 * Math.PI;
		for (const away of [14, 22])
			await page.mouse.move(
				box.x + box.width / 2 + away * Math.cos(angle),
				box.y + box.height / 2 + away * Math.sin(angle),
			);
		const text = (await readout(page).textContent()) ?? "";
		const [, atom] = /^BNZ 201 atom (C\d) in chain L · /.exec(text) ?? [];
		if (atom) seen.add(atom);
	}
	expect(seen.size).toBeGreaterThanOrEqual(4);
});

test("where two atoms are behind each other the one in front is told", async ({
	page,
}) => {
	await opens(page);
	await shows(page, "Ribbon", "Sticks");
	const { model: whole } = boundOf(RECORDS["RNA-001"]);
	const all = residuesOf(whole).flatMap((residue) =>
		residue.atoms
			.filter(({ element }) => element !== "H")
			.map((atom) => ({ atom, residue, at: [atom.x, atom.y, atom.z] as Vec })),
	);
	const points = residuesOf(whole).flatMap(({ atoms }) =>
		atoms.map(({ x, y, z }): Vec => [x, y, z]),
	);
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	const radius = radiusOf(points, mean(points));
	const camera = fitted(
		points,
		firstTurn(points, stacksOf(residuesOf(whole))),
		box,
		radius,
	);
	const seen = all.map((one) => ({
		...one,
		...onPane(camera, box, radius, one.at),
	}));
	/** Two atoms of one residue, one behind the other, with nothing else before them. */
	const found = seen.flatMap((behind) => {
		const near = seen.filter(
			({ x, y }) => Math.hypot(x - behind.x, y - behind.y) < 2 * behind.scale,
		);
		const [front] = near.sort((a, b) => b.near - a.near);
		const away = Math.hypot(front.x - behind.x, front.y - behind.y);
		return front.residue === behind.residue &&
			front.near - behind.near > 1.2 &&
			away > 0.1 * behind.scale &&
			away < 0.3 * behind.scale
			? [{ behind, front }]
			: [];
	});
	expect(found.length).toBeGreaterThan(2);
	for (const { behind, front } of found.slice(0, 3)) {
		await page.mouse.move(box.x + behind.x, box.y + behind.y);
		await expect(readout(page)).toContainText(
			` atom ${front.atom.name.replace("'", "′")} `,
		);
	}
});

test("a ligand that takes the place of bases is told, also by a step back", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "20-24");
	await expect(said(page)).toContainText("5 nt of RNA-001");
	await presses(page, "MG");
	await page.waitForTimeout(600);
	await expect(said(page)).toHaveText(MG + TWICE);
	await goesTo(page, "20-24");
	await expect(said(page)).toContainText("5 nt of RNA-001");
	await page.keyboard.press(`${MOD}+z`);
	await expect(said(page)).toContainText("MG 202 in chain L, selected again");
	await expect(said(page)).not.toContainText("cleared");
	// Two bases tell how far apart they are; and of one the bar says how a second one is measured, with what is in the hand.
	await goesTo(page, "20");
	await expect(page.locator("[data-slot=hint]")).toHaveText(
		"To measure, for example: Go to 20, 44",
	);
	await goesTo(page, "20, 45");
	await expect(said(page)).toContainText(
		"A20 to C45: 62.1 Å in chains A and B between the nearest atoms",
	);
});

test("in a narrow table what touches a ligand stands beside its name", async ({
	page,
}) => {
	await opens(page);
	await shows(page, "Ribbon", "Table");
	// The keys go on in the table, though the picture is there a moment longer.
	await expect(page.locator("[data-slot=model-table]")).toBeFocused();
	await goesTo(page, "BNZ");
	const row = table(page).getByRole("row", { name: /BNZ/ });
	const texts = () =>
		row
			.getByRole("gridcell")
			.evaluateAll((all) =>
				all
					.filter((one) => one.checkVisibility())
					.map((one) => one.textContent?.trim()),
			);
	for (const [width, cells] of [
		[
			1500,
			[
				"L",
				"201",
				"BNZ",
				"nonenot in the record",
				"",
				"",
				"A21 (3.3), C22 (3.4)",
			],
		],
		[1200, ["L", "201", "BNZ", "within 4 Å: A21 (3.3), C22 (3.4)"]],
		[840, ["L", "201", "BNZ", "within 4 Å: A21 (3.3), C22 (3.4)"]],
	] as const) {
		await page.setViewportSize({ width, height: 640 });
		await page.waitForTimeout(200);
		await goesTo(page, "BNZ");
		// The first is the box.
		expect((await texts()).slice(1), `${width}`).toEqual(cells);
	}
});

/** How long the lines are on the pane, the longest one first. */
const lineLengths = async (page: Page) =>
	(
		await lines(page).evaluateAll((all) =>
			all.map((one) => {
				const { x1, x2, y1, y2 } = (
					one instanceof SVGLineElement ? one : one.querySelector("line")
				) as SVGLineElement;
				return Math.hypot(
					x1.baseVal.value - x2.baseVal.value,
					y1.baseVal.value - y2.baseVal.value,
				);
			}),
		)
	).sort((a, b) => b - a);

test("what is measured is shown so large that both ends can be told apart, and never too large for the pane", async ({
	page,
}) => {
	await opens(page);
	// A base that is asked for with the ligand is shown with it, and not only the one or the other.
	await goesTo(page, "BNZ, 24");
	await page.waitForTimeout(400);
	const [far] = await lineLengths(page);
	expect(far).toBeGreaterThan(120);
	await goesTo(page, "BNZ, 45");
	await page.waitForTimeout(400);
	const { width = 0, height = 0 } = (await model(page).boundingBox()) ?? {};
	const [farther] = await lineLengths(page);
	expect(farther).toBeGreaterThan(120);
	expect(farther).toBeLessThan(Math.max(width, height));
	// The bases that it touches are nearer: from the whole model one press shows their atoms.
	await goesTo(page, "BNZ");
	await button(page, "Select 2 nt within 4 Å").click();
	await model(page).focus();
	await page.keyboard.press("0");
	await button(page, "Zoom to selection").click();
	await page.waitForTimeout(400);
	const [near] = await lineLengths(page);
	expect(near).toBeGreaterThan(35);
});

test("a base that a ligand touches keeps the colour of its value", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "BNZ");
	/** Points that are as blue as nitrogen. */
	const blue = () =>
		model(page)
			.locator("canvas")
			.evaluate((at: HTMLCanvasElement) => {
				const small = document.createElement("canvas");
				[small.width, small.height] = [at.width, at.height];
				const on = small.getContext("2d");
				on?.drawImage(at, 0, 0);
				const { data = [] } = on?.getImageData(0, 0, at.width, at.height) ?? {};
				let count = 0;
				for (let i = 0; i < data.length; i += 4)
					if (data[i + 2] > data[i] + 60) count += 1;
				return count;
			});
	await page.waitForTimeout(400);
	expect(await blue()).toBe(0);
	// Without values they are told by their elements.
	await page.getByRole("button", { name: /^Colour by/ }).click();
	await page.getByRole("menuitemradio", { name: "Element" }).click();
	await expect.poll(blue).toBeGreaterThan(100);
});

test("what comes to lie under a pointer that rests is not told in place of what was asked for", async ({
	page,
}) => {
	await opens(page);
	const box = await model(page).boundingBox();
	if (!box) throw new Error("there is no model");
	await drawing(page).focus();
	// Close up a base that the ligand touches is here.
	await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.6);
	await goesTo(page, "BNZ");
	await page.waitForTimeout(500);
	await expect(readout(page)).toHaveText(BNZ);
	await page.mouse.move(box.x + box.width * 0.4 + 1, box.y + box.height * 0.6);
	await expect(readout(page)).toContainText("A21 ·");
});

test("two bases in two copies are not measured in one of them once the other is hidden, and asked for they come back", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "145 in chain A, 120 in chain B");
	await expect(note(page)).toHaveText(
		/^C45 in chain A to A20 in chain B: \d+\.\d Å between the nearest atoms/,
	);
	const across = await note(page).textContent();
	await expect(copies(page)).toHaveText("45 in chain A, 20 in chain B");
	await hides(page, /^Chain B/);
	// Another base 20 is there, but that is not the one that was asked for.
	await expect(note(page)).toHaveCount(0);
	await expect(lines(page)).toHaveCount(0);
	await expect(copies(page)).toHaveText(
		"45 in chain A, 20 in chain B (hidden)",
	);
	await model(page).focus();
	await goesTo(page, "145 in chain A, 120 in chain B");
	await expect(readout(page)).toContainText("Chain B is shown again · ");
	await expect(note(page)).toHaveText(across as string);
	await expect(copies(page)).toHaveText("45 in chain A, 20 in chain B");
});

test("a ligand whose copy is hidden is not measured to the other one, and says why", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "BNZ");
	await expect(lines(page)).toHaveCount(2);
	await hides(page, /^Chain A/);
	await expect(lines(page)).toHaveCount(0);
	await expect(readout(page)).toHaveText(`${BNZ} · chain A is hidden`);
	await expect(button(page, "Select 2 nt within 4 Å")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await model(page).focus();
	// Whoever asks for a base with it is led to the copy that it touches.
	await goesTo(page, "BNZ, 21");
	await expect(readout(page)).toContainText("Chain A is shown again · ");
	await expect(note(page)).toHaveText(
		"A21 in chain A to BNZ 201: 3.3 Å between the nearest atoms, C5 and C5",
	);
});

test("several that are hidden are all shown again when they are asked for", async ({
	page,
}) => {
	await opens(page);
	for (const name of [/^BNZ/, /^MG/, /^Chain B/]) await hides(page, name);
	await model(page).focus();
	await goesTo(page, "BNZ, MG");
	await expect(readout(page)).toContainText("BNZ and MG are shown again · ");
	await expect(lengths(page).filter({ hasText: /^[\d.]+ Å$/ })).toHaveCount(1);
	// The copy that nobody asked for stays hidden.
	await expect(
		page.getByRole("button", { name: "Parts · 1 hidden" }),
	).toBeVisible();
	await goesTo(page, "chain B");
	await expect(readout(page)).toContainText("Chain B is shown again");
	await expect(page.getByRole("button", { name: "Parts" })).toBeVisible();
});

test("a base that was meant in a copy that is hidden is not measured in the other one", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "BNZ, 24");
	const far = "A24 in chain A to BNZ 201: 15.5 Å";
	await expect(note(page).first()).toContainText(far);
	await hides(page, /^Chain A/);
	await expect(copies(page)).toHaveText("in chain A (hidden), also in chain B");
	await expect(lines(page)).toHaveCount(0);
	await expect(note(page).filter({ hasText: " to " })).toHaveCount(0);
	await hides(page, /^Chain A/);
	await expect(note(page).first()).toContainText(far);
	await expect(copies(page)).toHaveText("measured in chain A");
	// Also without a ligand, and then with a base of the other copy beside it.
	await model(page).focus();
	await page.keyboard.press("Escape");
	await goesTo(page, "B:120");
	await hides(page, /^Chain B/);
	await expect(copies(page)).toHaveText("in chain B (hidden), also in chain A");
	await shows(page, "Ribbon", "Table");
	await goesTo(page, "A:150");
	await page.keyboard.press(`${MOD}+z`);
	await expect(copies(page)).toHaveText("in chain B (hidden), also in chain A");
	await hides(page, /^Chain B/);
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	await goesTo(page, "BNZ, B:120");
	// To the two bases that the ligand touches, and to that one.
	await expect(copies(page)).toHaveText("measured in chains A and B");
});

test("a base goes along to the copy that the person is led to, and one that stays in a hidden copy is drawn as one of another", async ({
	page,
}) => {
	await opens(page);
	/** How much of the drawing is as bright as the outline of what is selected. */
	const bright = async () => {
		for (let i = 0; i < 2; i++) await page.keyboard.press("0");
		await page.waitForTimeout(400);
		return model(page)
			.locator("canvas")
			.evaluate((at: HTMLCanvasElement) => {
				const small = document.createElement("canvas");
				[small.width, small.height] = [at.width, at.height];
				const on = small.getContext("2d");
				on?.drawImage(at, 0, 0);
				const { data = [] } = on?.getImageData(0, 0, at.width, at.height) ?? {};
				let count = 0;
				for (let i = 0; i < data.length; i += 4)
					if (Math.min(data[i], data[i + 1], data[i + 2]) > 215) count += 1;
				return count;
			});
	};
	await goesTo(page, "B:120");
	await hides(page, /^Chain B/);
	await expect(copies(page)).toHaveText("in chain B (hidden), also in chain A");
	await model(page).focus();
	const other = await bright();
	await goesTo(page, "A:120");
	await expect(copies(page)).toHaveText("in chain A");
	expect(await bright()).toBeGreaterThan(1.3 * other);
	// Of two bases in two copies the one whose copy is seen keeps its outline.
	const withoutB = async (bases: string) => {
		await hides(page, /^Chain B/);
		await goesTo(page, bases);
		await hides(page, /^Chain B/);
		await model(page).focus();
	};
	await withoutB("B:145, B:120");
	await expect(copies(page)).toHaveText("in chain B (hidden), also in chain A");
	await expect(lines(page)).toHaveCount(0);
	const others = await bright();
	await withoutB("A:145, B:120");
	await expect(copies(page)).toHaveText(
		"45 in chain A, 20 in chain B (hidden)",
	);
	expect(await bright()).toBeGreaterThan(1.1 * others);
	await goesTo(page, "A:120");
	await hides(page, /^Chain B/);
	await model(page).focus();
	await goesTo(page, "B:120");
	await expect(copies(page)).toHaveText("in chain B, also in chain A");
	for (let i = 0; i < 2; i++) {
		await page.keyboard.press("t");
		await page.waitForTimeout(400);
	}
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await hides(page, /^Chain B/);
	await expect(copies(page)).toHaveText("in chain A");
});

test("what was selected in a copy stays there when that is hidden, however it was selected", async ({
	page,
}) => {
	await opens(page);
	const isHidden = "in chain B (hidden), also in chain A";
	const selects = [
		() => goesTo(page, "B:105-110"),
		async () => {
			await goesTo(page, "B:120");
			await page.keyboard.press("Shift+ArrowRight");
			await page.keyboard.press("Shift+ArrowRight");
		},
		async () => {
			await goesTo(page, "B:130");
			await page.keyboard.press("s");
		},
	];
	for (const does of selects) {
		await does();
		await expect(copies(page)).toHaveText("in chain B, also in chain A");
		await hides(page, /^Chain B/);
		await expect(copies(page)).toHaveText(isHidden);
		await hides(page, /^Chain B/);
		await expect(copies(page)).toHaveText("in chain B, also in chain A");
	}
	await hides(page, /^Chain B/);
	await model(page).focus();
	// To look closer at what is left changes nothing of that. It takes a step to mean the other one.
	await page.keyboard.press("t");
	await expect(said(page)).toHaveText("Closer to the selection");
	await expect(copies(page)).toHaveText(isHidden);
	await goesTo(page, "A:130");
	await expect(copies(page)).toHaveText("in chain A");
	await page.keyboard.press(`${MOD}+z`);
	await expect(copies(page)).toHaveText(isHidden);
});

test("of several bases in a copy that is hidden one is taken out: the others are meant there still", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "A:120, A:145");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	await hides(page, /^Chain A/);
	const isHidden = "in chain A (hidden), also in chain B";
	await expect(copies(page)).toHaveText(isHidden);
	await model(page).focus();
	await page.keyboard.press("Space");
	await expect(selection(page)).toHaveText(/^1 nt of RNA-001 \((20|45)\)$/);
	await expect(copies(page)).toHaveText(isHidden);
	// A click without a key is another selection, though the base was in the last one.
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 20 and 45");
	const at = await drawing(page)
		.locator("[data-slot=drawing-cursor]")
		.boundingBox();
	if (!at) throw new Error("no cursor");
	await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
	await expect(selection(page)).toHaveText(/^1 nt of RNA-001/);
	await expect(copies(page)).toHaveText("in chain B");
});

test("beside a ligand nothing is told of a base in a hidden copy that is not shown", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "B:120");
	await hides(page, /^Chain B/);
	await model(page).focus();
	await page.keyboard.press("0");
	await page.waitForTimeout(400);
	await presses(page, "BNZ", ["ControlOrMeta"]);
	await expect(readout(page)).toContainText("BNZ 201");
	await expect(copies(page)).toHaveText("in chain B (hidden), also in chain A");
	await expect(note(page).filter({ hasText: " to BNZ" })).toHaveCount(0);
	await expect(said(page)).toContainText("BNZ 201");
	await expect(said(page)).not.toContainText("A20 in chain A to BNZ");
	// What touches the base of that number in the copy that is seen is not told of the one that was meant.
	await page.keyboard.press("Escape");
	await goesTo(page, "B:120-122");
	await hides(page, /^Chain B/);
	await expect(copies(page)).toHaveText("in chain B (hidden), also in chain A");
	await page.waitForTimeout(200);
	await expect(note(page).filter({ hasText: "BNZ" })).toHaveCount(0);
	await hides(page, /^Chain B/);
	await goesTo(page, "A:121");
	await hides(page, /^Chain A/);
	await expect(
		note(page).filter({ hasText: /BNZ.*chain A is hidden/ }),
	).toHaveCount(1);
});

test("of three copies one is hidden: the others are looked at, and what was selected in it stays there", async ({
	page,
}) => {
	await opens(page, "three");
	const isHidden = "in chain B (hidden), also in chains A and C";
	for (const [bases, where, whereNow] of [
		["B:120", "in chain B, also in chains A and C", isHidden],
		["B:130-135", "in chain B, also in chains A and C", isHidden],
		[
			"A:145, B:120",
			"45 in chain A, 20 in chain B",
			"45 in chain A, 20 in chain B (hidden)",
		],
	]) {
		await goesTo(page, bases);
		await expect(copies(page)).toHaveText(where);
		await hides(page, /^Chain B/);
		await expect(copies(page)).toHaveText(whereNow);
		await model(page).focus();
		for (let i = 0; i < 3; i++) {
			await page.keyboard.press("t");
			await page.waitForTimeout(400);
			await expect(copies(page)).toHaveText(whereNow);
		}
		await hides(page, /^Chain B/);
		await model(page).focus();
	}
	await expect(copies(page)).toHaveText("45 in chain A, 20 in chain B");
	// Where it is meant in one that is seen it goes along to the next.
	await goesTo(page, "A:130");
	await page.keyboard.press("t");
	await page.waitForTimeout(400);
	await page.keyboard.press("t");
	await expect(copies(page)).not.toHaveText(/^in chain A,/);
	await expect(copies(page)).toHaveText(
		/^in chain [BC], also in chains A and /,
	);
});

test("a base that is asked for beside a ligand is that of the copy that this touches, whichever was meant before", async ({
	page,
}) => {
	await opens(page);
	const hint = page.locator("[data-slot=hint]");
	const far = note(page).filter({ hasText: " to BNZ 201" });
	for (const keys of [[], ["Escape"]]) {
		await goesTo(page, "B:120");
		for (const key of keys) await page.keyboard.press(key);
		await goesTo(page, "BNZ");
		const text = ((await hint.textContent()) ?? "").replace(/^.*Go to /, "");
		await goesTo(page, text);
		await expect(far).toHaveCount(1);
		await expect(far).toContainText(/^[ACGU]\d+ in chain A to BNZ 201: /);
		await page.keyboard.press("Escape");
	}
	await goesTo(page, "B:120");
	await goesTo(page, "BNZ, 24");
	await expect(far).toContainText("A24 in chain A to BNZ 201: 15.5 Å");
	await goesTo(page, "B:120");
	await goesTo(page, "MG");
	await goesTo(page, "24");
	await expect(readout(page)).toContainText("124 in chain A");
	await expect(copies(page)).toHaveText("in chain A, also in chain B");
	// A chain that is named goes before all that.
	await goesTo(page, "BNZ, B:124");
	await expect(far).toContainText(["A24 in chain B to BNZ 201: 107.9 Å"]);
});

test("what is hidden beside a base changes nothing of the copy where it is meant", async ({
	page,
}) => {
	await opens(page);
	const hint = page.locator("[data-slot=hint]");
	await goesTo(page, "24");
	await goesTo(page, "BNZ, 24");
	await presses(page, "BNZ", ["ControlOrMeta"]);
	await expect(copies(page)).toHaveText("in chains A and B");
	await hides(page, /^MG/);
	await expect(copies(page)).toHaveText("in chains A and B");
	await hides(page, /^MG/);
	// A step back says the same as what stands there.
	await model(page).focus();
	await goesTo(page, "BNZ, 24");
	await hides(page, /^Chain A/);
	await model(page).focus();
	await page.keyboard.press(`${MOD}+z`);
	await expect(copies(page)).toHaveText("measured in chain A");
	await expect(said(page)).toContainText("Measured in chain A");
	await expect(said(page)).not.toContainText("In chains A and B");
	// What touches the same base of the other copy is none of this one.
	await goesTo(page, "B:121");
	const touches = note(page).filter({ hasText: "BNZ 201" });
	await expect(touches).toHaveCount(0);
	await hides(page, /^Chain A/);
	await expect(copies(page)).toHaveText("in chain B");
	await expect(touches).toHaveCount(0);
	await hides(page, /^Chain A/);
	// Position 17 is missing in chain A: with chain B hidden there is nothing to measure from.
	await model(page).focus();
	await goesTo(page, "B:117");
	await expect(hint).toContainText("To measure, for example: Go to 17, ");
	await hides(page, /^Chain B/);
	await model(page).focus();
	await page.keyboard.press("Shift");
	await expect(hint).toHaveCount(0);
});

test("that a chain is shown again is said also where the next thing is asked for at once", async ({
	page,
}) => {
	await opens(page);
	await said(page)
		.first()
		.evaluate((at) => {
			const all: string[] = [];
			Object.assign(window, { all });
			new MutationObserver(() => all.push(at.textContent ?? "")).observe(at, {
				childList: true,
				subtree: true,
				characterData: true,
			});
		});
	const all = () =>
		page.evaluate(() => (window as unknown as { all: string[] }).all);
	await hides(page, /^Chain B/);
	await model(page).focus();
	await goesTo(page, "B:120");
	await goesTo(page, "BNZ");
	await expect(said(page)).toContainText("BNZ 201");
	expect((await all()).join("\n")).toContain("Chain B is shown again");
	const before = (await all()).length;
	await goesTo(page, "30");
	await expect(said(page)).toContainText("G30");
	expect((await all()).slice(before).join("\n")).not.toContain("shown again");
});

test("of two bases in two copies each is told of in its own", async ({
	page,
}) => {
	await opens(page);
	// That chain A lacks position 18, or that nothing touches 21 in chain B, is not asked.
	for (const [both, text] of [
		["A:121, B:140", "21 and 40"],
		["A:121, B:118", "18 and 21"],
	]) {
		await goesTo(page, both);
		await expect(selection(page)).toHaveText(`2 nt of RNA-001: ${text}`);
		await expect(note(page)).toHaveText([
			/^A21 in chain A to [CG]\d+ in chain B: /,
			"BNZ 201 within 4 Å: 3.3 Å from A21 in chain A",
		]);
	}
});

test("of two ligands that are measured it is said which one is hidden", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "BNZ, MG");
	await expect(readout(page)).toContainText("44.6 Å");
	await hides(page, /^BNZ/);
	await expect(readout(page)).toHaveText(
		"BNZ 201 and MG 202 in chain L · BNZ 201 is hidden",
	);
	await hides(page, /^MG/);
	await expect(readout(page)).toHaveText(
		"BNZ 201 and MG 202 in chain L · hidden",
	);
	await hides(page, /^BNZ/);
	await hides(page, /^MG/);
	await expect(readout(page)).toContainText("44.6 Å");
});

test("what the bar says can be typed leads to a distance", async ({ page }) => {
	await opens(page);
	const hint = page.locator("[data-slot=hint]");
	for (const [asked, begins, ...keys] of [
		["24", "24, ", "ArrowRight", "ArrowRight", "ArrowRight"],
		["A:165", "65, "],
		["BNZ", "BNZ 201, "],
		["P:3-7", "P:3-7, "],
		["chain P", "chain P, "],
	]) {
		await goesTo(page, asked);
		for (const key of keys) await page.keyboard.press(key);
		await expect(hint, asked).toContainText(
			`To measure, for example: Go to ${begins}`,
		);
		const text = ((await hint.textContent()) ?? "").replace(/^.*Go to /, "");
		await goesTo(page, text);
		await expect(
			note(page).filter({ hasText: /between the nearest atoms/ }),
			text,
		).toHaveCount(1);
		await model(page).focus();
		await page.keyboard.press("Escape");
	}
});

test("what is said of two bases in two copies is what stands there, and asked for again nothing has changed", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "30");
	await goesTo(page, "A:145, B:120");
	const where = "45 in chain A, 20 in chain B";
	await expect(copies(page)).toHaveText(where);
	await expect(said(page)).toContainText(where);
	await expect(said(page)).not.toContainText("chains A and B");
	await goesTo(page, "A:145, B:120");
	await expect(copies(page)).toHaveText(where);
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("1 nt of RNA-001 (30)");
	// What is shown again has to be known before anything else.
	await hides(page, /^Chain B/);
	await model(page).focus();
	await goesTo(page, "A:145, B:120");
	await expect(said(page)).toHaveText(/^Chain B is shown again\. /);
	// And of what touches the bases, that the copy where it does so is hidden.
	await hides(page, /^Chain A/);
	await model(page).focus();
	await goesTo(page, "20-24");
	await expect(note(page).filter({ hasText: "BNZ 201" })).toHaveText(
		"BNZ 201 within 4 Å: 3.3 Å from A21 in chain A · chain A is hidden",
	);
});

test("another model has none of what was selected in the last one", async ({
	page,
}) => {
	await opens(page);
	const becomes = (kind: string) =>
		page.evaluate((kind) => {
			history.replaceState(null, "", `/?structure=RNA-001&model=${kind}`);
			dispatchEvent(new PopStateEvent("popstate"));
		}, kind);
	await goesTo(page, "BNZ");
	await expect(readout(page)).toHaveText(BNZ);
	await becomes("complex");
	// The ligand of this one touches nothing, and it is not the one that was asked for.
	await expect(lines(page)).toHaveCount(0);
	await expect(selection(page)).toContainText("Arrows move");
	await expect(readout(page)).not.toContainText("BNZ");
	await model(page).focus();
	await goesTo(page, "145 in chain A, 120 in chain B");
	await expect(copies(page)).toHaveText("45 in chain A, 20 in chain B");
	await becomes("bound");
	// The bases are the record's and stay; which copies they were in was so of the last file.
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 20 and 45");
	await expect(note(page)).toContainText("in chains A and B");
});

test("what is measured anew is said, also where the bases stay the same", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "24");
	await expect(said(page)).toContainText("24");
	await goesTo(page, "BNZ, 24");
	await expect(said(page)).toContainText(
		"A24 in chain A to BNZ 201: 15.5 Å between the nearest atoms",
	);
	// It was a step of its own: the ligand goes, and the base stays.
	await page.keyboard.press(`${MOD}+z`);
	await expect(selection(page)).toHaveText("1 nt of RNA-001 (24)");
	await page.keyboard.press(`${MOD}+Shift+z`);
	await expect(selection(page)).toHaveText(
		"BNZ 201 in chain L and 1 nt of RNA-001 (24)",
	);
	// The same base in the two copies.
	await page.keyboard.press("Escape");
	await goesTo(page, "124 in chain A, 124 in chain B");
	await expect(said(page)).toContainText(
		/A24 in chain A to A24 in chain B: \d+\.\d Å/,
	);
	await expect(copies(page)).toHaveText("24 in chain A, 24 in chain B");
});

test("from a base that was asked for in one copy it is measured to one in the other", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "B:120");
	await expect(readout(page)).toContainText("120 in chain B");
	await shows(page, "Ribbon", "Table");
	// The first row is that of the other copy.
	await page.keyboard.press("Home");
	await page.keyboard.press("Space");
	await expect(selection(page)).toHaveText("2 nt of RNA-001: 1 and 20");
	await expect(copies(page)).toHaveText("20 in chain B, 1 in chain A");
	await expect(page.locator("[data-slot=table-note]")).toHaveText(
		/^A20 in chain B to A1 in chain A: \d+\.\d Å between the nearest atoms/,
	);
});

test("a ligand that is not selected any more is said to be so", async ({
	page,
}) => {
	await opens(page);
	await goesTo(page, "MG");
	await expect(readout(page)).toHaveText(MG);
	await page.keyboard.press("Escape");
	await expect(said(page)).toContainText(
		"MG 202 in chain L is not selected any more",
	);
	await expect(lines(page)).toHaveCount(0);
});
