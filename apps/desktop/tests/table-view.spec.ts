// The table viewer on its development page (docs/design/design-system.md, section 6, "Viewers").
import { expect, type Locator, type Page, test } from "@playwright/test";
import { TABLES } from "../src/viewers/table/dev/made";
import { DEV } from "./components-page";

test.use({
	baseURL: DEV,
	viewport: { width: 820, height: 420 },
	permissions: ["clipboard-read", "clipboard-write"],
});

const ROW = 28;
const HEAD = 32;
const table = (page: Page) => page.locator("[data-slot=table]");
const field = (page: Page) => page.getByRole("textbox");
const spoken = (page: Page) => page.locator("[data-slot=announcer]");
const copies = (page: Page) => page.getByRole("button", { name: /^Copy/ });
const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
const column = (page: Page, name: string) =>
	page.getByRole("columnheader", { name, exact: true });
/** The cells of one column that are drawn, from the top. For who listens the numbers of the rows are a column too. */
const cells = (page: Page, index: number) =>
	table(page).locator(`[role=gridcell][aria-colindex="${index + 1}"]`);
const taken = (page: Page) =>
	table(page).locator("[role=gridcell][aria-selected=true]");
/** The cell or the name that the keys are on, as whoever listens comes to it. */
const here = (page: Page) =>
	table(page).evaluate((grid) => {
		const id = grid.getAttribute("aria-activedescendant");
		return id && document.getElementById(id)?.textContent;
	});
const isHere = (page: Page, text: string | null) =>
	expect.poll(() => here(page)).toBe(text);
const asked = (page: Page) =>
	page.evaluate(
		() => (window.tableDev?.asked ?? []) as { from: number; sort?: number }[],
	);
/** All of the cell with the keys, over the table. */
const whole = (page: Page) => page.locator("[data-slot=table-whole]");
const words = (page: Page) => page.getByRole("dialog");
const numbers = (page: Page) => table(page).getByRole("rowheader");
/** It is said that not all rows stay taken. */
const few = (page: Page) =>
	page
		.locator("[data-sonner-toast]")
		.getByText("Only up to 500 rows stay selected");
const isSilent = async (page: Page) => {
	await page.waitForTimeout(200);
	expect(await few(page).count()).toBe(0);
};
/** Nine cells. */
const draws = async (page: Page) => {
	await page.mouse.click(...(await middle(page, 1, 1)));
	await page.keyboard.down("Shift");
	await page.mouse.click(...(await middle(page, 3, 3)));
	await page.keyboard.up("Shift");
	await expect(taken(page)).toHaveCount(9);
};
const finds = async (page: Page, find: string, told: string) => {
	await field(page).fill(find);
	await expect(spoken(page)).toContainText(told);
};
const fails = (page: Page, fails: boolean) =>
	page.evaluate((fails) => {
		if (window.tableDev) window.tableDev.fails = fails;
	}, fails);
/** The names that are shaded. */
const named = (page: Page) =>
	table(page).locator("[role=columnheader][aria-selected=true]");
/** On which sides of the cells that are taken the line round them goes, cell by cell. */
const lines = (page: Page, of = "gridcell") =>
	table(page).evaluate(
		(grid, of) =>
			[...grid.querySelectorAll(`[role=${of}][aria-selected=true]`)].map(
				(one) => {
					const at = one.querySelector("[data-slot=table-line]");
					const line = at && getComputedStyle(at);
					return (["Top", "Right", "Bottom", "Left"] as const)
						.filter((side) => line && line[`border${side}Width`] !== "0px")
						.map((side) => side[0].toLowerCase())
						.join("");
				},
			),
		of,
	);
const pasted = (page: Page) =>
	page.evaluate(() => navigator.clipboard.readText());

async function opens(page: Page, query = "") {
	await page.goto(`/?table${query}`);
	await expect(table(page)).toBeVisible({ timeout: 30_000 });
	// Until Studio's letters are there the columns can have another width.
	await page.evaluate(() => document.fonts.ready);
}
/** The middle of a cell as it is drawn: the so many-th column that is there, and the so many-th row from the top. */
async function middle(page: Page, index: number, row: number) {
	const box = await cells(page, index).nth(row).boundingBox();
	if (!box) throw new Error("no such cell is drawn");
	return [box.x + box.width / 2, box.y + box.height / 2] as const;
}
async function drags(
	page: Page,
	from: readonly [number, number],
	to: readonly [number, number],
) {
	await page.mouse.move(...(await middle(page, ...from)));
	await page.mouse.down();
	await page.mouse.move(...(await middle(page, ...to)), { steps: 4 });
}
const keys = async (page: Page, ...all: string[]) => {
	for (const key of all) await page.keyboard.press(key);
};

test.describe("with the pointer", () => {
	test.beforeEach(({ page }) => opens(page));

	test("it opens in the order of the file, with measures shown short and every cell of a number whole", async ({
		page,
	}) => {
		await expect(cells(page, 1).nth(1)).toHaveText("RNA-002");
		await expect(table(page).getByRole("rowheader").nth(1)).toHaveText("2");
		await expect(cells(page, 7).nth(2)).toHaveText("1.04337e-17");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(taken(page)).toHaveCount(0);
		await expect(copies(page)).toHaveCount(0);
		// No number ends in "…".
		const cut = await table(page).evaluate((grid) =>
			[...grid.querySelectorAll("[role=gridcell].justify-end span")]
				.filter((one) => one.scrollWidth > one.clientWidth)
				.map((one) => one.textContent),
		);
		expect(cut).toEqual([]);
	});

	test("a press takes a cell, a drag a block, and copying gives what the file has", async ({
		page,
	}) => {
		await page.mouse.click(...(await middle(page, 7, 2)));
		// It stays as it was, and all of its digits stand over the table.
		await expect(taken(page)).toHaveText(["1.04337e-17"]);
		await expect(whole(page)).toHaveText("1.043369275596491e-17");
		await expect(cells(page, 7).nth(1)).toHaveText("1.49439e-6");
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toBe("1.043369275596491e-17");

		await drags(page, [1, 1], [3, 3]);
		await page.mouse.up();
		await expect(taken(page)).toHaveCount(9);
		await button(page, "Copy 9 cells").click();
		await expect(button(page, "Copied")).toBeVisible();
		expect(await pasted(page)).toBe(
			"RNA-002\tlncRNA\t22361.586\nRNA-003\tsnoRNA\t172.755\nRNA-004\tmiRNA\t9.801",
		);
		// The keys are still in the table.
		await keys(page, "ArrowDown");
		await isHere(page, "773.309");
		await expect(button(page, "Copy 1 cell")).toBeVisible();
	});

	test("a press on a number takes the row, and Shift all rows up to another", async ({
		page,
	}) => {
		await numbers(page).nth(1).click();
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await numbers(page)
			.nth(4)
			.click({ modifiers: ["Shift"] });
		await button(page, "Copy 4 rows").click();
		const lines = (
			await expect
				.poll(() => pasted(page))
				.toContain("rna_id\tclass\tbaseMean")
				.then(() => pasted(page))
		).split("\n");
		expect(lines).toHaveLength(5);
		expect(lines[1]).toMatch(/^RNA-002\tlncRNA\t22361.586\t/);
		expect(lines[1].split("\t")).toHaveLength(9);
	});

	test("with Shift a press draws the block to where it is", async ({
		page,
	}) => {
		await page.mouse.click(...(await middle(page, 2, 4)));
		await page.keyboard.down("Shift");
		await page.mouse.click(...(await middle(page, 1, 1)));
		await page.mouse.click(...(await middle(page, 3, 5)));
		await page.keyboard.up("Shift");
		await expect(button(page, "Copy 4 cells")).toBeVisible();
		await expect(taken(page)).toHaveText([
			"tRNA",
			"773.309",
			"tRNA",
			"33307.3",
		]);
	});

	test("a press beside the rows lets go of what was taken", async ({
		page,
	}) => {
		await opens(page, "=small");
		await page.mouse.click(...(await middle(page, 1, 1)));
		await expect(taken(page)).toHaveCount(1);
		const box = await table(page).boundingBox();
		if (!box) throw new Error("no table is drawn");
		await page.mouse.click(box.x + 300, box.y + HEAD + ROW * 3 + 20);
		await expect(taken(page)).toHaveCount(0);
		await page.mouse.click(...(await middle(page, 1, 1)));
		await expect(taken(page)).toHaveCount(1);
		await page.mouse.click(box.x + box.width - 20, box.y + HEAD + 10);
		await expect(taken(page)).toHaveCount(0);
	});

	test("a block that is drawn beyond the edge goes on, and stops when it is let go", async ({
		page,
	}) => {
		const box = await table(page).boundingBox();
		if (!box) throw new Error("no table is drawn");
		await page.mouse.move(...(await middle(page, 1, 2)));
		await page.mouse.down();
		await page.mouse.move(box.x + 100, box.y + box.height + 20, { steps: 3 });
		await expect(cells(page, 1).first()).not.toHaveText("RNA-001");
		await expect
			.poll(async () => Number((await here(page))?.slice(4)))
			.toBeGreaterThan(40);
		await page.mouse.up();
		const last = await here(page);
		await page.waitForTimeout(200);
		expect(await here(page)).toBe(last);
		const rows = Number(last?.slice(4)) - 2;
		await expect(button(page, `Copy ${rows} cells`)).toBeVisible();
	});

	test("a name puts the rows in order: up, down, and as in the file", async ({
		page,
	}) => {
		await column(page, "baseMean").click();
		await expect(cells(page, 3).first()).toHaveText("1");
		await expect(column(page, "baseMean")).toHaveAttribute(
			"aria-sort",
			"ascending",
		);
		await expect(spoken(page)).toContainText("By baseMean, ascending");
		await column(page, "baseMean").click();
		await expect(cells(page, 3).first()).toHaveText(/^9\d{4}\.\d$/);
		await expect(column(page, "baseMean")).toHaveAttribute(
			"aria-sort",
			"descending",
		);
		await column(page, "baseMean").click();
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		await expect(spoken(page)).toContainText("In the order of the file");
		await expect(table(page).locator("[aria-sort$=ending]")).toHaveCount(0);
	});

	test("the row keeps the number that it has in the file", async ({ page }) => {
		await column(page, "class").click();
		await expect(cells(page, 2).first()).toHaveText("lncRNA");
		const [id, number] = await Promise.all([
			cells(page, 1).nth(3).textContent(),
			table(page).getByRole("rowheader").nth(3).textContent(),
		]);
		expect(Number(id?.slice(4))).toBe(Number(number));
		expect(Number(number)).toBeGreaterThan(4);
	});

	test("the rows with a word are left, and the word is marked in them", async ({
		page,
	}) => {
		await expect(field(page)).toHaveAccessibleName("Find in 12,480 rows");
		await field(page).fill("rna-20");
		await expect(spoken(page)).toContainText("110 rows with rna-20");
		await expect(cells(page, 1).first()).toHaveText("RNA-200");
		await expect(table(page).locator("mark").first()).toHaveText("RNA-20");
		await button(page, "Show all rows").click();
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		await expect(field(page)).toBeFocused();
		await expect(field(page)).toHaveValue("");
		await expect(table(page).locator("mark")).toHaveCount(0);
	});

	test("the order stays when rows are looked for, and the other way round", async ({
		page,
	}) => {
		await column(page, "class").click();
		await expect(cells(page, 2).first()).toHaveText("lncRNA");
		await field(page).fill("rna-20");
		await expect(spoken(page)).toContainText("110 rows");
		await expect(cells(page, 2).first()).toHaveText("lncRNA");
		await column(page, "rna_id").click();
		await expect(cells(page, 1).first()).toHaveText("RNA-200");
		await column(page, "rna_id").click();
		await expect(cells(page, 1).first()).toHaveText("RNA-2099");
	});

	test("where nothing has the word it says so", async ({ page }) => {
		await field(page).fill("xyz");
		await expect(table(page)).toContainText("No row has “xyz”");
		await expect(spoken(page)).toContainText("0 rows with xyz");
	});

	test("a cell of which not all is shown opens with a double press, and no other", async ({
		page,
	}) => {
		await page.mouse.dblclick(...(await middle(page, 1, 2)));
		await page.waitForTimeout(150);
		await expect(words(page)).toHaveCount(0);
		await page.mouse.dblclick(...(await middle(page, 7, 2)));
		await expect(words(page)).toHaveText("1.043369275596491e-17");
		await keys(page, "Escape");
		await expect(words(page)).toHaveCount(0);
		await expect(table(page)).toBeFocused();
		await keys(page, "End");
		await expect(column(page, "sequence")).toBeVisible();
		await page.mouse.dblclick(...(await middle(page, 9, 2)));
		await expect(words(page)).toHaveText(/^[ACGU]{40,}$/);
		await expect(words(page)).toHaveAccessibleName("sequence");
		await keys(page, "Escape");
		await expect(words(page)).toHaveCount(0);
		await expect(table(page)).toBeFocused();
		// Escape has closed the words only.
		await expect(taken(page)).toHaveCount(1);
	});

	test("a column is drawn wider, and fitted to its words with a double press", async ({
		page,
	}) => {
		const wide = async () => (await column(page, "class").boundingBox())?.width;
		const before = (await wide()) ?? 0;
		const edge = column(page, "class").locator("[data-slot=table-edge]");
		const box = await edge.boundingBox();
		if (!box) throw new Error("the edge is not drawn");
		await page.mouse.move(box.x + 4, box.y + 10);
		await page.mouse.down();
		await page.mouse.move(box.x + 64, box.y + 10, { steps: 3 });
		expect(Math.abs(((await wide()) ?? 0) - before - 60)).toBeLessThan(2);
		await page.mouse.move(box.x - 400, box.y + 10, { steps: 3 });
		expect(await wide()).toBe(48);
		await page.mouse.up();
		await page.mouse.move(box.x + 100, box.y + 10);
		expect(await wide()).toBe(48);
		const now = await edge.boundingBox();
		if (!now) throw new Error("the edge is not drawn");
		await page.mouse.dblclick(now.x + 4, now.y + 10);
		// "riboswitch" is among the rows in sight.
		await expect.poll(wide).toBeGreaterThan(80);
		expect(await wide()).toBeLessThan(before + 10);
		// None of it has put the rows in an order.
		expect(
			(await asked(page)).filter(({ sort }) => sort !== undefined),
		).toEqual([]);
	});

	test("the wheel moves it, and the first column and the names stay", async ({
		page,
	}) => {
		await page.mouse.move(...(await middle(page, 3, 4)));
		await page.mouse.wheel(0, 280);
		await expect(cells(page, 1).first()).toHaveText("RNA-011");
		const x = (await column(page, "rna_id").boundingBox())?.x;
		await page.mouse.wheel(5000, 0);
		await expect(column(page, "sequence")).toBeVisible();
		expect((await column(page, "rna_id").boundingBox())?.x).toBe(x);
		await expect(cells(page, 1).first()).toHaveText("RNA-011");
		await expect(column(page, "class")).toHaveCount(0);
	});

	test("the bar at its side brings the last rows", async ({ page }) => {
		await field(page).focus();
		const box = await table(page).boundingBox();
		if (!box) throw new Error("no table is drawn");
		await page.mouse.move(box.x + box.width - 6, box.y + HEAD + 14);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width - 6, box.y + box.height + 50, {
			steps: 5,
		});
		await page.mouse.up();
		await expect(cells(page, 1).last()).toHaveText("RNA-12480");
		// It is the pointer's alone: the keys stay where they were.
		await expect(field(page)).toBeFocused();
		const foot = await cells(page, 1).last().boundingBox();
		expect((foot?.y ?? 0) + (foot?.height ?? 0)).toBeLessThanOrEqual(
			box.y + box.height,
		);
		// What was passed by has not been asked for: the first page, and a few at most.
		expect((await asked(page)).length).toBeLessThan(8);
	});
});

test.describe("with the keys", () => {
	test.beforeEach(async ({ page }) => {
		await opens(page);
		await field(page).focus();
		await keys(page, "ArrowDown");
		await expect(table(page)).toBeFocused();
	});

	test("the arrows go from cell to cell, and as far as the table with the key for it", async ({
		page,
	}) => {
		await isHere(page, "RNA-001");
		await keys(page, "ArrowDown", "ArrowRight");
		await isHere(page, "lncRNA");
		await keys(page, "End");
		await expect.poll(() => here(page)).toMatch(/^[ACGU]{20,}$/);
		await expect(column(page, "sequence")).toBeVisible();
		await keys(page, "Home", "ControlOrMeta+ArrowDown");
		await isHere(page, "RNA-12480");
		await keys(page, "ArrowDown");
		await isHere(page, "RNA-12480");
		await keys(page, "ControlOrMeta+Home");
		await isHere(page, "RNA-001");
		await keys(page, "PageDown");
		await isHere(page, "RNA-010");
		await keys(page, "PageUp", "PageUp");
		await isHere(page, "RNA-001");
	});

	test("with Shift they draw a block, which Escape lets go of", async ({
		page,
	}) => {
		await keys(page, "ArrowDown", "Shift+ArrowDown", "Shift+ArrowRight");
		await expect(taken(page)).toHaveText([
			"RNA-002",
			"lncRNA",
			"RNA-003",
			"snoRNA",
		]);
		await keys(page, "Shift+ArrowUp", "Shift+ArrowUp");
		await expect(taken(page)).toHaveText([
			"RNA-001",
			"miRNA",
			"RNA-002",
			"lncRNA",
		]);
		await expect(named(page)).toHaveCount(0);
		// Over the first row are the names: they are copied with it then.
		await keys(page, "Shift+ArrowUp");
		await expect(named(page)).toHaveText(["rna_id", "class"]);
		await expect(taken(page)).toHaveCount(4);
		await expect(spoken(page)).toContainText(
			"4 cells selected, with the names",
		);
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("4 cells copied");
		expect(await pasted(page)).toBe(
			"rna_id\tclass\nRNA-001\tmiRNA\nRNA-002\tlncRNA",
		);
		await keys(page, "Escape");
		await expect(taken(page)).toHaveCount(0);
		await keys(page, "ArrowDown", "Shift+Space", "Shift+ArrowDown");
		await expect(button(page, "Copy 2 rows")).toBeVisible();
	});

	test("over the first row are the names, and Enter puts the rows in order", async ({
		page,
	}) => {
		await keys(page, "ArrowRight", "ArrowRight", "ArrowUp");
		await isHere(page, "baseMean");
		await keys(page, "Enter");
		await expect(spoken(page)).toContainText("By baseMean, ascending");
		await isHere(page, "baseMean");
		await keys(page, "Enter");
		await expect(spoken(page)).toContainText("By baseMean, descending");
		await keys(page, "ArrowDown");
		await expect.poll(() => here(page)).toMatch(/^9\d{4}\.\d+$/);
		await keys(page, "ArrowUp", "ArrowUp");
		await isHere(page, "baseMean");
	});

	test("on the names nothing is taken, and everything is without moving the keys", async ({
		page,
	}) => {
		await keys(page, "ArrowRight", "ArrowDown");
		await expect(taken(page)).toHaveCount(1);
		await keys(page, "ArrowUp", "ArrowUp");
		await isHere(page, "class");
		await expect(taken(page)).toHaveCount(0);
		await keys(page, "ArrowDown", "ArrowDown", "ControlOrMeta+a");
		await expect(button(page, "Copy 12,480 rows")).toBeVisible();
		await isHere(page, "lncRNA");
	});

	test("everything is taken and copied, also the rows that are not here", async ({
		page,
	}) => {
		await keys(page, "ControlOrMeta+a");
		await expect(spoken(page)).toContainText("12,480 rows selected");
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("12,480 rows copied", {
			timeout: 20_000,
		});
		const lines = (await pasted(page)).split("\n");
		expect(lines).toHaveLength(12_481);
		expect(lines[12_480]).toMatch(/^RNA-12480\t/);
		// The view has stayed where it was.
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
	});

	test("the field for finding is a key away, and Escape empties it", async ({
		page,
	}) => {
		await keys(page, "ControlOrMeta+f");
		await expect(field(page)).toBeFocused();
		await field(page).fill("rna-77");
		await expect(cells(page, 1).first()).toHaveText("RNA-770");
		await keys(page, "ArrowDown");
		await expect(table(page)).toBeFocused();
		await keys(page, "ControlOrMeta+f");
		await expect
			.poll(() =>
				field(page).evaluate((at: HTMLInputElement) => [
					at.selectionStart,
					at.selectionEnd,
				]),
			)
			.toEqual([0, 6]);
		await keys(page, "Escape");
		await expect(field(page)).toHaveValue("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		// It is still at the one that was found.
		await isHere(page, "RNA-770");
	});

	test("Enter reads a cell as a whole, and brings back one that is out of sight", async ({
		page,
	}) => {
		await keys(page, "ArrowDown", "End", "Enter");
		await expect(words(page)).toHaveText(/^[ACGU]{40,}$/);
		await keys(page, "Escape");
		await expect(words(page)).toHaveCount(0);
		await page.mouse.move(400, 200);
		await page.mouse.wheel(0, 4000);
		await expect(cells(page, 1).first()).not.toHaveText("RNA-001");
		await isHere(page, null);
		await keys(page, "Enter");
		await expect.poll(() => here(page)).toMatch(/^[ACGU]{30,}…?$/);
		await expect(words(page)).toHaveCount(0);
	});
});

test.describe("other files", () => {
	test("rows are asked for where one is, and not where one only passed by", async ({
		page,
	}) => {
		await opens(page, "=huge");
		await table(page).focus();
		await keys(page, "ControlOrMeta+End");
		await expect.poll(() => here(page)).toMatch(/^[ACGU]{20,}$/);
		await expect(cells(page, 1).last()).toHaveText("RNA-3000000");
		await expect(table(page).getByRole("rowheader").last()).toHaveText(
			"3000000",
		);
		expect((await asked(page)).map(({ from }) => from)).toEqual([0, 2_999_800]);
	});

	test("with hundreds of columns only those in sight are drawn", async ({
		page,
	}) => {
		await opens(page, "=wide");
		await expect(table(page)).toHaveAttribute("aria-colcount", "602");
		await expect(column(page, "sample_600")).toHaveCount(0);
		expect(await table(page).getByRole("columnheader").count()).toBeLessThan(
			12,
		);
		await table(page).focus();
		await keys(page, "End");
		await expect(column(page, "sample_600")).toBeVisible();
		await expect(column(page, "rna_id")).toBeVisible();
	});

	test("too much at once is not copied, and it says so", async ({ page }) => {
		await opens(page, "=huge");
		await table(page).focus();
		await keys(page, "ControlOrMeta+a", "ControlOrMeta+c");
		await expect(
			page.getByText(
				"Not copied: that is more than the clipboard takes (2,000,000 cells).",
			),
		).toBeVisible();
	});

	test("a formula is copied as text", async ({ page }) => {
		await opens(page, "=small");
		await page.mouse.click(...(await middle(page, 1, 2)));
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toBe("'=SUM(B1:B2)");
	});

	test("who copies hears when it is not as in the file", async ({ page }) => {
		await opens(page, "=small");
		const toast = page.locator("[data-sonner-toast]");
		await page.mouse.click(...(await middle(page, 1, 0)));
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await toast.count()).toBe(0);
		await page.mouse.click(...(await middle(page, 1, 2)));
		await keys(page, "ControlOrMeta+c");
		await expect(toast).toHaveText(
			"Copied with a ' before 1 cell, or a spreadsheet would work it out.",
		);
	});

	test("for who listens each cell stands under its own name", async ({
		page,
	}) => {
		await opens(page, "=small");
		const row = (n: number) =>
			table(page)
				.getByRole("row")
				.nth(n)
				.locator("[aria-colindex]")
				.evaluateAll((all) =>
					all.map((one) => [
						one.getAttribute("role"),
						one.getAttribute("aria-colindex"),
						one.getAttribute("aria-label") ?? one.textContent,
					]),
				);
		expect(await row(0)).toEqual([
			["columnheader", "1", "Row"],
			["columnheader", "2", "Sample"],
			["columnheader", "3", "Reads"],
			["columnheader", "4", "Column 3"],
		]);
		expect(await row(1)).toEqual([
			["rowheader", "1", "1"],
			["gridcell", "2", "WT"],
			["gridcell", "3", "1200"],
			["gridcell", "4", "kept"],
		]);
		await expect(table(page)).toHaveAttribute("aria-colcount", "4");
	});

	test("a column without a name has none here, and is called something for who listens", async ({
		page,
	}) => {
		await opens(page, "=small");
		await expect(column(page, "Column 3")).toBeVisible();
		await expect(column(page, "Column 3")).toHaveText("");
	});

	test("a column of names in another alphabet is as wide as they are, and no wider", async ({
		page,
	}) => {
		await opens(page, "=letters");
		const name = cells(page, 1).first();
		await expect(name).toHaveText("контроль, 37 °C");
		const spare = () =>
			name.evaluate((at) => {
				const range = document.createRange();
				range.selectNodeContents(at);
				const words = range.getBoundingClientRect().width;
				return at.getBoundingClientRect().width - 20 - words;
			});
		// The letters of that alphabet can come later, and the column then follows them.
		await expect.poll(spare).toBeGreaterThanOrEqual(0);
		// Measured as the cell draws them, and not as heavy as a name: whole pixels are all that is left.
		expect(await spare()).toBeLessThan(1);
	});

	test("no name is cut that has as many letters as the others", async ({
		page,
	}) => {
		await opens(page, "=names");
		const least = () =>
			cells(page, 1).evaluateAll((all) =>
				Math.min(
					...all.map((at) => {
						const range = document.createRange();
						range.selectNodeContents(at);
						const words = range.getBoundingClientRect().width;
						return at.getBoundingClientRect().width - 20 - words;
					}),
				),
			);
		await expect(cells(page, 1).nth(1)).toHaveText("ENSG00000444888");
		await expect.poll(least).toBeGreaterThanOrEqual(0);
		const edge = column(page, "Gene").locator("[data-slot=table-edge]");
		await edge.dblclick();
		expect(await least()).toBeGreaterThanOrEqual(0);
		// One that came later, and is longer.
		await cells(page, 1).first().click();
		await page.keyboard.press("ControlOrMeta+ArrowDown");
		await expect(cells(page, 1).last()).toHaveText("ENSG000004448880");
		expect(await least()).toBeGreaterThanOrEqual(0);
	});

	test("a cell with lines of its own stands in one line, and is read and copied with all of them", async ({
		page,
	}) => {
		await opens(page, "=notes");
		const note = cells(page, 2).first();
		await expect(note).toHaveText("first line↵second line↵=1+1");
		const [at, line] = await Promise.all([
			note.boundingBox(),
			note.locator("span").boundingBox(),
		]);
		expect(line?.height).toBeLessThan(at?.height ?? 0);
		expect(line?.y).toBeGreaterThan(at?.y ?? 0);
		// Also where the rest of the column are numbers, with more letters that are not as wide.
		const [kd, seen] = await Promise.all([
			cells(page, 3).nth(3).boundingBox(),
			cells(page, 3).nth(3).locator("span").boundingBox(),
		]);
		await expect(cells(page, 3).nth(3)).toHaveText("mmol, see↵memo");
		expect(seen?.height).toBeLessThan(kd?.height ?? 0);
		await expect(page.getByRole("columnheader", { name: "Note" })).toHaveText(
			"Note↵by hand",
		);
		await page.mouse.dblclick(...(await middle(page, 2, 0)));
		const open = words(page).locator("[tabindex='0']");
		await expect(open).toBeVisible();
		expect(await open.evaluate((one) => one.textContent)).toBe(
			"first line\nsecond line\r\n=1+1",
		);
		await keys(page, "Escape");
		await expect(table(page)).toBeFocused();
		await keys(page, "ControlOrMeta+c");
		// One cell is a text; its last line would be worked out in a spreadsheet.
		await expect
			.poll(() => pasted(page))
			.toMatch(/^first line\nsecond line\r?\n'=1\+1$/);
		await expect(
			page.locator("[data-sonner-toast]").getByText("Copied with a ' before"),
		).toBeVisible();
		await page.mouse.click(...(await middle(page, 2, 1)));
		// Over the table too every space is there.
		expect(
			await whole(page)
				.locator("p")
				.evaluate((one) => [one.textContent, getComputedStyle(one).whiteSpace]),
		).toEqual(["two  spaces,\ttab", "pre"]);
		await numbers(page).first().click();
		await keys(page, "ControlOrMeta+c");
		await expect
			.poll(() => pasted(page))
			.toMatch(
				/^Sample\t"Note\nby hand"\tKd\nWT 1\t"first line\nsecond line\r?\n'=1\+1"\t1,5$/,
			);
		const html = await page.evaluate(async () => {
			const [item] = await navigator.clipboard.read();
			return (await item.getType("text/html")).text();
		});
		expect(html).toContain("<table");
		expect(html).toMatch(/first line<br[^>]*>second line<br[^>]*>'=1\+1/);
	});

	test("with commas in its numbers they are found with a comma or a point", async ({
		page,
	}) => {
		await opens(page, "=notes");
		for (const typed of ["1,5", "1.5"]) {
			await field(page).fill(typed);
			await expect(spoken(page)).toContainText(`8 rows with ${typed}`);
			await expect(table(page).locator("mark").first()).toHaveText("1,5");
			await keys(page, "Enter", "Enter");
			await expect(taken(page)).toHaveText("1,5");
			await expect(taken(page)).toHaveAttribute("aria-colindex", "4");
			await expect(whole(page)).toHaveText("1,5");
			await expect(spoken(page)).toContainText("Kd, 1,5, 2 of 8 rows");
			// As a paper has it, too.
			await field(page).fill("1,5 × 10⁰");
			await expect(spoken(page)).toContainText("rows with 1,5e0");
			await expect(table(page).locator("mark").first()).toHaveText("1,5");
		}
	});

	test("a file without rows says so, and has nothing to look for", async ({
		page,
	}) => {
		await opens(page, "=empty");
		await expect(table(page)).toContainText("No rows");
		await expect(field(page)).toHaveCount(0);
		await table(page).focus();
		await keys(
			page,
			"ArrowDown",
			"ControlOrMeta+a",
			"ControlOrMeta+c",
			"Enter",
		);
		await expect(copies(page)).toHaveCount(0);
	});

	test("what has to be known of the file stands over it", async ({ page }) => {
		await opens(page, "&file=gone");
		await expect(
			page
				.getByText(
					"The version you opened is gone: this is the file as it is now.",
				)
				.first(),
		).toBeVisible();
		await expect(spoken(page)).toContainText(
			"The version you opened is gone: this is the file as it is now.",
		);
	});

	test("a file that could not be read is read again", async ({ page }) => {
		await page.goto("/?table&file=refused");
		await expect(
			page
				.getByRole("main")
				.getByText("The file is missing or cannot be read."),
		).toBeVisible({ timeout: 30_000 });
		await button(page, "Read it again").click();
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		await expect(table(page)).toBeFocused();
	});

	test("while an order is on its way the rows from before are there, and dim", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await page.mouse.click(...(await middle(page, 1, 2)));
		await column(page, "baseMean").click();
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		// They are not in that order yet.
		await expect(table(page).locator("[aria-sort$=ending]")).toHaveCount(0);
		await expect(column(page, "baseMean").locator("svg")).toHaveCSS(
			"opacity",
			"0.4",
		);
		const rows = table(page).getByRole("row").filter({ hasText: "RNA-001" });
		await expect(rows.locator("..")).toHaveCSS("opacity", "0.5");
		// Nobody takes one of them for one of the others.
		await page.mouse.click(...(await middle(page, 2, 4)));
		await numbers(page).nth(4).click();
		await keys(page, "ControlOrMeta+a");
		await expect(taken(page)).toHaveText(["RNA-003"]);
		await keys(page, "ControlOrMeta+c");
		await expect(
			page
				.locator("[data-sonner-toast]")
				.getByText("Not copied: other rows are on their way."),
		).toBeVisible();
		await expect(cells(page, 3).first()).toHaveText("1");
		await expect(column(page, "baseMean")).toHaveAttribute(
			"aria-sort",
			"ascending",
		);
		await expect(column(page, "baseMean").locator("svg")).toHaveCSS(
			"opacity",
			"1",
		);
		await page.mouse.click(...(await middle(page, 2, 4)));
		await expect(taken(page)).toHaveCount(1);
		await expect(table(page).getByRole("row").nth(0).locator("..")).toHaveCSS(
			"opacity",
			"1",
		);
	});

	test("of two orders asked for quickly the last one counts", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await column(page, "baseMean").click();
		await column(page, "class").click();
		await expect(cells(page, 2).first()).toHaveText("lncRNA");
		await page.waitForTimeout(300);
		await expect(cells(page, 2).first()).toHaveText("lncRNA");
		await expect(spoken(page)).not.toContainText("By baseMean");
		await expect(column(page, "class")).toHaveAttribute(
			"aria-sort",
			"ascending",
		);
	});

	test("an answer that fails after something else was asked for is not told", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await fails(page, true);
		await column(page, "baseMean").click();
		await page.waitForTimeout(600);
		await column(page, "class").click();
		// The first one fails by now, and the second one comes.
		await page.waitForTimeout(700);
		await fails(page, false);
		await expect(cells(page, 2).first()).toHaveText("lncRNA");
		await expect(spoken(page)).not.toContainText("cannot be read");
		await expect(page.getByText("cannot be read")).toHaveCount(0);
	});

	test("that rows further on did not come is not said over those that are here", async ({
		page,
	}) => {
		await opens(page);
		await fails(page, true);
		const why = page.locator("main").getByText("cannot be read");
		await page.mouse.move(...(await middle(page, 2, 2)));
		await page.mouse.wheel(0, 155 * ROW);
		await expect(cells(page, 1).first()).toHaveText("RNA-156");
		await expect
			.poll(async () => (await asked(page)).some(({ from }) => from === 200))
			.toBe(true);
		await page.waitForTimeout(200);
		expect(await why.count()).toBe(0);
		await page.mouse.wheel(0, 40 * ROW);
		await expect(why).toBeVisible();
	});

	test("rows that do not come can be asked for again", async ({ page }) => {
		await opens(page);
		await table(page).focus();
		await fails(page, true);
		await keys(page, "ControlOrMeta+ArrowDown");
		const why = page
			.locator("main")
			.getByText("The file is missing or cannot be read.");
		await expect(why).toBeVisible();
		await expect(spoken(page)).toContainText(
			"The file is missing or cannot be read.",
		);
		await fails(page, false);
		await button(page, "Read it again").click();
		await isHere(page, "RNA-12480");
		await expect(why).toHaveCount(0);
		await expect(table(page)).toBeFocused();
	});

	test("an order that could not be made leaves the rows as they were, and can be asked for again", async ({
		page,
	}) => {
		await opens(page);
		await fails(page, true);
		await field(page).fill("ribo");
		const why = page
			.locator("main")
			.getByText("The file is missing or cannot be read.");
		await expect(why).toBeVisible();
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		// Going on does not hide that these are other rows than those that were asked for.
		await page.mouse.move(...(await middle(page, 2, 2)));
		await page.mouse.wheel(0, 300);
		await expect(cells(page, 1).first()).not.toHaveText("RNA-001");
		await expect(why).toBeVisible();
		await page.mouse.wheel(0, -300);
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		// What was typed is still there.
		await expect(field(page)).toHaveValue("ribo");
		// And the rows are not those that were asked for.
		await expect(page.locator("[data-slot=table-rows]")).toHaveCSS(
			"opacity",
			"0.5",
		);
		await page.mouse.click(...(await middle(page, 2, 2)));
		await expect(taken(page)).toHaveCount(0);
		await fails(page, false);
		await button(page, "Read it again").click();
		await expect(spoken(page)).toContainText("2,496 rows with ribo");
		await expect(why).toHaveCount(0);
		await expect(table(page)).toBeFocused();
		// Where only the order is not the one that was asked for, whoever goes on has seen it.
		await fails(page, true);
		await column(page, "class").click();
		await expect(why).toBeVisible();
		await page.mouse.click(...(await middle(page, 2, 2)));
		await expect(why).toHaveCount(0);
		await expect(taken(page)).toHaveText(["riboswitch"]);
	});

	test("a file that has another version by now is read anew, and looks as somebody had it before", async ({
		page,
	}) => {
		await opens(page);
		await field(page).fill("ribo");
		await expect(spoken(page)).toContainText("2,496 rows");
		await column(page, "baseMean").click();
		await expect(spoken(page)).toContainText("By baseMean");
		await table(page).focus();
		await keys(page, "ArrowUp", "Alt+ArrowRight", "Alt+ArrowRight");
		const wide = (await column(page, "baseMean").boundingBox())?.width;
		await page.evaluate(() => {
			if (window.tableDev) window.tableDev.version = 2;
		});
		await page.mouse.move(...(await middle(page, 2, 2)));
		await page.mouse.wheel(0, 1000 * ROW);
		await expect(
			page.getByText("The file has changed: these are its rows now."),
		).toBeVisible();
		await expect(column(page, "baseMean")).toHaveAttribute(
			"aria-sort",
			"ascending",
		);
		await expect(table(page)).toHaveAttribute("aria-rowcount", "2497");
		await expect(table(page).getByRole("row").nth(1)).toHaveAttribute(
			"aria-rowindex",
			"1002",
		);
		await expect(cells(page, 2).first()).toHaveText("riboswitch");
		expect((await column(page, "baseMean").boundingBox())?.width).toBe(wide);
		await expect(field(page)).toHaveValue("ribo");
		await expect(table(page)).toBeFocused();
	});

	test("the order goes with its column where that stands elsewhere now, and is gone with it", async ({
		page,
	}) => {
		await opens(page);
		const changes = (version: number) =>
			page.evaluate((version) => {
				if (window.tableDev) window.tableDev.version = version;
			}, version);
		await column(page, "baseMean").click();
		await expect(column(page, "baseMean")).toHaveAttribute(
			"aria-sort",
			"ascending",
		);
		await changes(10);
		// What is asked for now is answered in the file as it is by then, and the word that was typed stays.
		await column(page, "baseMean").click();
		await expect(column(page, "batch")).toBeVisible();
		await expect(column(page, "baseMean")).toHaveAttribute(
			"aria-sort",
			"descending",
		);
		await expect(cells(page, 4).first()).toHaveText(/^9\d{4}/);
		await column(page, "stat").click();
		await expect(column(page, "stat")).toHaveAttribute(
			"aria-sort",
			"ascending",
		);
		await changes(20);
		await field(page).fill("lnc");
		await expect(column(page, "batch")).toHaveCount(0);
		await expect(column(page, "stat")).toHaveCount(0);
		await expect(field(page)).toHaveValue("lnc");
		await expect(spoken(page)).toContainText("rows with lnc");
		await expect(table(page).locator("[aria-sort$=ending]")).toHaveCount(0);
		await expect(cells(page, 2).first()).toHaveText("lncRNA");
	});

	test("a word that is typed while rows bring the news is not lost, and it is told once", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await page.evaluate(() => {
			if (window.tableDev) window.tableDev.version = 2;
		});
		await page.mouse.move(...(await middle(page, 2, 2)));
		await page.mouse.wheel(0, 300 * ROW);
		await page.waitForTimeout(700);
		await field(page).fill("ribo");
		await expect(
			page.locator("[data-sonner-toast]").getByText("The file has changed"),
		).toHaveCount(1);
		await expect(spoken(page)).toContainText("2,496 rows with ribo");
		await expect(field(page)).toHaveValue("ribo");
		expect(
			await page
				.getByText("The file has changed: these are its rows now.")
				.count(),
		).toBe(1);
	});

	test("whoever only reads a file that changes stays where they are in it", async ({
		page,
	}) => {
		await opens(page);
		await page.evaluate(() => {
			if (window.tableDev) window.tableDev.version = 2;
		});
		await page.mouse.move(...(await middle(page, 2, 2)));
		await page.mouse.wheel(2000, 0);
		await expect(column(page, "class")).toHaveCount(0);
		await page.mouse.wheel(0, 1000 * ROW);
		await expect(
			page
				.locator("[data-sonner-toast]")
				.getByText("The file has changed: these are its rows now."),
		).toBeVisible();
		await expect(cells(page, 1).first()).toHaveText("RNA-1001");
		await expect(column(page, "sequence")).toBeVisible();
	});

	test("a cell that was given only in part is read and copied as a whole", async ({
		page,
	}) => {
		await opens(page, "=long");
		await page.mouse.dblclick(...(await middle(page, 2, 0)));
		await expect
			.poll(async () => (await words(page).textContent())?.length)
			.toBe(4000);
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toHaveLength(4000);
	});
});

test.describe("what nobody may take for something else", () => {
	test("a number that has no room is not shown in part, at either edge and in no column", async ({
		page,
	}) => {
		await opens(page);
		const grid = await table(page).boundingBox();
		if (!grid) throw new Error("no table is drawn");
		await page.mouse.move(grid.x + 300, grid.y + 150);
		const seen = new Set<string>();
		for (let i = 0; i < 24; i++) {
			const all = await table(page).evaluate((grid) =>
				[...grid.querySelectorAll("[role=gridcell]")].map((cell) => {
					const words = cell.firstElementChild;
					return {
						row: Number(cell.parentElement?.getAttribute("aria-rowindex")) - 2,
						column: Number(cell.getAttribute("aria-colindex")) - 2,
						text: words?.textContent ?? "",
						isCut: !!words && words.scrollWidth > words.clientWidth,
						isNumber: cell.classList.contains("justify-end"),
						left: cell.getBoundingClientRect().left,
					};
				}),
			);
			for (const { text, isCut, isNumber } of all) {
				if (!isNumber) continue;
				expect(isCut, text).toBe(false);
				expect(text).toMatch(/^(|…|NA|-?\d+(\.\d+)?(e-?\d+)?)$/);
			}
			for (const { row, column, text } of all)
				if (row === 0 && column > 1 && column < 8 && /\d/.test(text))
					seen.add(`${column} ${text}`);
			await page.mouse.wheel(17, 0);
			await page.waitForTimeout(30);
		}
		// Of each column only ever its one number has been there.
		expect([...seen].sort()).toEqual([
			"2 21751.3",
			"3 0.011506",
			"4 0.179458",
			"5 0.064116",
			"6 0.888602",
			"7 1",
		]);
	});

	test("who listens hears the number also where there is no room for it", async ({
		page,
	}) => {
		await opens(page);
		await page.mouse.move(...(await middle(page, 3, 4)));
		await page.mouse.wheel(47, 0);
		const narrow = cells(page, 8).filter({ hasText: "…" }).first();
		await expect(narrow).toHaveAccessibleName(/^\d.*\d$/);
	});

	test("a column by which the rows are put in order comes into sight as a whole", async ({
		page,
	}) => {
		// The edge of the pane cuts it, and no number has room. Where that is depends on how wide the system's letters are.
		await opens(page, "&width=1400&height=300");
		const its = await column(page, "padj").boundingBox();
		if (!its) throw new Error("it is not in sight");
		const MARGIN = 16;
		const width = Math.round(its.x + (its.width * 2) / 3 + MARGIN);
		await opens(page, `&width=${width}&height=300`);
		const unseen = cells(page, 8).filter({ hasText: "…" });
		await expect(unseen.first()).toBeVisible();
		await column(page, "padj").click();
		await expect(spoken(page)).toContainText("By padj, ascending");
		await expect(cells(page, 8).first()).toHaveText(/^\d\.\d+e-\d+$/);
		await expect(unseen).toHaveCount(0);
		// And who presses again presses the same.
		await column(page, "padj").click();
		await expect(spoken(page)).toContainText("By padj, descending");
	});

	test("who listens hears a cell also where the edge leaves no room for its words", async ({
		page,
	}) => {
		await opens(page, "&height=300");
		// What is missing stands last.
		await table(page).focus();
		await keys(page, "ControlOrMeta+End");
		await column(page, "padj").click();
		await expect(spoken(page)).toContainText("By padj, ascending");
		await table(page).focus();
		await keys(page, "ControlOrMeta+End");
		await expect(numbers(page).last()).not.toHaveText("12480");
		await page.mouse.move(...(await middle(page, 1, 2)));
		await page.mouse.wheel(-3000, 0);
		// Also a word so short that it would just have room.
		const all = new Map<string, string | null>();
		for (let i = 0; i < 60; i++) {
			const slim = await table(page).evaluate((grid) =>
				[...grid.querySelectorAll<HTMLElement>("[role=gridcell]")]
					.filter((one) => one.offsetWidth <= 44 && one.offsetWidth > 2)
					.map((one) => [one.textContent, one.getAttribute("aria-label")]),
			);
			for (const [shown, label] of slim) {
				expect(shown).toBe("");
				all.set(label ?? "", shown);
			}
			await page.mouse.wheel(11, 0);
			await page.waitForTimeout(20);
		}
		expect([...all.keys()]).toContain("NA");
		expect([...all.keys()]).not.toContain("");
	});

	test("over the table a number is there as a whole or not at all, and a text as far as it goes", async ({
		page,
	}) => {
		await opens(page, "&width=440&height=300");
		await table(page).focus();
		await keys(page, "End", "ArrowLeft", "ArrowLeft", "ArrowDown", "ArrowDown");
		const all = whole(page).locator("p");
		await expect(all).toHaveText("1.043369275596491e-17");
		await expect(all).toBeVisible();
		await expect(whole(page).getByText("…")).toHaveCount(0);
		for (const width of ["360px", "330px", "300px"]) {
			await page
				.locator("main")
				.evaluate((at, width) => at.style.setProperty("width", width), width);
			await expect
				.poll(() =>
					all.evaluate(
						(at) =>
							at.scrollWidth <= at.clientWidth ||
							getComputedStyle(at).visibility === "hidden",
					),
				)
				.toBe(true);
		}
		await expect(all).toBeHidden();
		await expect(whole(page).getByText("…")).toBeVisible();
		await keys(page, "End");
		await expect(whole(page).locator("p")).toHaveCSS(
			"text-overflow",
			"ellipsis",
		);
	});

	test("the last thing that was copied is what is in the clipboard", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await table(page).focus();
		await keys(page, "ControlOrMeta+a", "ControlOrMeta+c");
		await expect(button(page, "Copying…")).toBeVisible();
		await page.mouse.click(...(await middle(page, 1, 2)));
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		await page.waitForTimeout(3000);
		expect(await pasted(page)).toBe("RNA-003");
		await expect(spoken(page)).not.toContainText("12,480 rows copied");
		await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
	});

	test("a block that is drawn beyond the edge ends with the last row that is seen", async ({
		page,
	}) => {
		await opens(page);
		const grid = await table(page).boundingBox();
		if (!grid) throw new Error("no table is drawn");
		await page.mouse.move(...(await middle(page, 1, 5)));
		await page.mouse.wheel(0, 100 * ROW);
		await expect(cells(page, 1).first()).toHaveText("RNA-101");
		await page.mouse.down();
		await page.mouse.move(grid.x + 100, grid.y - 30, { steps: 3 });
		await page.waitForTimeout(150);
		await page.mouse.up();
		const first = await cells(page, 1).first().textContent();
		await isHere(page, first);
		const rows = 106 - Number(first?.slice(4)) + 1;
		await expect(button(page, `Copy ${rows} cells`)).toBeVisible();
	});

	test("the whole of a row is copied with the names, however it was taken, and the names are shaded then", async ({
		page,
	}) => {
		await opens(page);
		await table(page).getByRole("rowheader").nth(1).click();
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 row copied");
		const row = await pasted(page);
		expect(row).toMatch(/^rna_id\t/);
		await page.mouse.click(...(await middle(page, 1, 2)));
		await expect(named(page)).toHaveCount(0);
		await keys(page, "ArrowUp", "Shift+End", "Shift+ArrowLeft");
		await expect(named(page)).toHaveCount(0);
		await expect(numbers(page).nth(1)).toHaveCSS(
			"background-color",
			await numbers(page)
				.nth(5)
				.evaluate((at) => getComputedStyle(at).backgroundColor),
		);
		await keys(page, "Shift+ArrowRight");
		await expect(named(page).first()).toBeVisible();
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await keys(page, "ControlOrMeta+c");
		await expect(button(page, "Copied")).toBeVisible();
		expect(await pasted(page)).toBe(row);
		// What is taken next has not been copied yet.
		await keys(page, "ArrowDown");
		await expect(button(page, "Copied")).toHaveCount(0, { timeout: 500 });
	});

	test("a hole in what is taken is empty in the copy, and a column without a name has none there", async ({
		page,
	}) => {
		await opens(page, "=small");
		await numbers(page).first().click();
		await numbers(page)
			.nth(2)
			.click({ modifiers: ["Shift"] });
		await cells(page, 2)
			.nth(1)
			.click({ modifiers: ["ControlOrMeta"] });
		await keys(page, "ControlOrMeta+c");
		await expect
			.poll(() => pasted(page))
			.toBe("Sample\tReads\t\nWT\t1200\tkept\n∆loop\t\t\n'=SUM(B1:B2)\t\tno");
		// A letter takes it as a table.
		const html = await page.evaluate(async () => {
			const [item] = await navigator.clipboard.read();
			return (await item.getType("text/html")).text();
		});
		expect(html.match(/<tr>/g)).toHaveLength(4);
		expect(html).toContain("Reads</th>");
	});

	test("where nothing is taken nothing is copied, and it says so", async ({
		page,
	}) => {
		await opens(page);
		const toast = page.locator("[data-sonner-toast]");
		const says = async () => {
			await keys(page, "ControlOrMeta+c");
			await expect(toast.first()).toHaveText(
				"Not copied: nothing is selected.",
			);
			expect(await pasted(page)).toBe("before");
			await expect(whole(page)).toHaveText("");
			await page.reload();
			await expect(table(page)).toBeVisible({ timeout: 30_000 });
		};
		await page.evaluate(() => navigator.clipboard.writeText("before"));
		// Somebody has only made a column wider.
		const name = await column(page, "class").boundingBox();
		if (!name) throw new Error("no such name");
		await page.mouse.move(name.x + name.width, name.y + 10);
		await page.mouse.down();
		await page.mouse.move(name.x + name.width + 30, name.y + 10, { steps: 3 });
		await page.mouse.up();
		await says();
		// Or let go of what they had.
		await page.mouse.click(...(await middle(page, 2, 2)));
		await expect(whole(page)).toHaveText("snoRNA");
		await page.keyboard.down("ControlOrMeta");
		await page.mouse.click(...(await middle(page, 2, 2)));
		await page.keyboard.up("ControlOrMeta");
		await expect(taken(page)).toHaveCount(0);
		await says();
		// Or the rows that they had are in another order.
		await drags(page, [3, 1], [4, 4]);
		await page.mouse.up();
		await column(page, "class").click();
		await expect(spoken(page)).toContainText("By class, ascending");
		await says();
		// Who comes to it with the keys is on a cell.
		await field(page).focus();
		await keys(page, "Tab");
		await expect(table(page)).toBeFocused();
		await expect(taken(page)).toHaveText(["RNA-001"]);
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toBe("RNA-001");
	});
});

test.describe("several blocks, and whole columns", () => {
	test.beforeEach(({ page }) => opens(page));

	test("with the key for it blocks are taken beside each other and copied as one table", async ({
		page,
	}) => {
		await drags(page, [1, 0], [1, 2]);
		await page.mouse.up();
		await page.keyboard.down("ControlOrMeta");
		await drags(page, [4, 0], [4, 2]);
		await page.mouse.up();
		await page.keyboard.up("ControlOrMeta");
		await expect(taken(page)).toHaveCount(6);
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("6 cells copied");
		expect(await pasted(page)).toBe(
			"RNA-001\t0.011506\nRNA-002\t-2.359101\nRNA-003\t3.352703",
		);
		// Pressed again a cell is let go of, and with a drag all that it goes over.
		await page.keyboard.down("ControlOrMeta");
		await drags(page, [4, 1], [4, 2]);
		await expect(taken(page)).toHaveText([
			"RNA-001",
			"0.011506",
			"RNA-002",
			"RNA-003",
		]);
		await page.mouse.move(...(await middle(page, 1, 1)), { steps: 4 });
		await expect(taken(page)).toHaveText([
			"RNA-001",
			"0.011506",
			"RNA-003",
			"3.35270",
		]);
		await page.mouse.move(...(await middle(page, 4, 1)), { steps: 4 });
		await page.mouse.up();
		await page.keyboard.up("ControlOrMeta");
		await expect(taken(page)).toHaveText([
			"RNA-001",
			"0.011506",
			"RNA-002",
			"RNA-003",
			"3.35270",
		]);
		await isHere(page, "-2.35910");
		// It is where the keys are, and not copied: nothing of it is over the table.
		await expect(whole(page)).toHaveText("");
		// With Shift a new block begins there, and the rest stays as it is.
		await keys(page, "Shift+ArrowRight");
		await expect(taken(page)).toHaveCount(7);
		await keys(page, "Shift+ArrowLeft");
		await expect(taken(page)).toHaveCount(6);
		await keys(page, "Escape");
		await expect(taken(page)).toHaveCount(0);
	});

	test("rows that are not beside each other are taken by their numbers", async ({
		page,
	}) => {
		// The cell where one was before is none of them.
		await page.mouse.click(...(await middle(page, 3, 3)));
		for (const row of [1, 4, 6, 4])
			await numbers(page)
				.nth(row)
				.click({ modifiers: ["ControlOrMeta"] });
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("2 rows copied");
		const lines = (await pasted(page)).split("\n");
		expect(lines.map((line) => line.split("\t")[0])).toEqual([
			"rna_id",
			"RNA-002",
			"RNA-007",
		]);
	});

	test("whole columns are taken by their names, and the order stays as it was", async ({
		page,
	}) => {
		await page.mouse.click(...(await middle(page, 3, 3)));
		await column(page, "rna_id").click({ modifiers: ["ControlOrMeta"] });
		await column(page, "stat").click({ modifiers: ["ControlOrMeta"] });
		await expect(named(page)).toHaveText(["rna_id", "stat"]);
		await button(page, "Copy 2 columns").click();
		await expect(spoken(page)).toContainText("2 columns copied", {
			timeout: 20_000,
		});
		const lines = (await pasted(page)).split("\n");
		expect(lines).toHaveLength(12_481);
		expect(lines.slice(0, 2)).toEqual(["rna_id\tstat", "RNA-001\t0.064116"]);
		await expect(table(page).locator("[aria-sort=ascending]")).toHaveCount(0);
	});

	test("whole columns stay taken when rows are looked for or put in order", async ({
		page,
	}) => {
		await column(page, "class").click({ modifiers: ["ControlOrMeta"] });
		await column(page, "baseMean").click({ modifiers: ["Shift"] });
		await expect(button(page, "Copy 2 columns")).toBeVisible();
		await field(page).fill("rna-20");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "111");
		await expect(named(page)).toHaveText(["class", "baseMean"]);
		await button(page, "Copy 2 columns").click();
		await expect(spoken(page)).toContainText("2 columns copied");
		expect((await pasted(page)).split("\n")).toHaveLength(111);
		await column(page, "stat").click();
		await expect(spoken(page)).toContainText("By stat, ascending");
		await expect(named(page)).toHaveText(["class", "baseMean"]);
		// Cells are not the same ones in another order.
		await page.mouse.click(...(await middle(page, 3, 3)));
		await column(page, "stat").click();
		await expect(spoken(page)).toContainText("By stat, descending");
		await expect(taken(page)).toHaveCount(0);
	});

	test("with the keys: a column, a cell beside others, and another block", async ({
		page,
	}) => {
		await table(page).focus();
		await keys(page, "ArrowRight", "ArrowUp", "ControlOrMeta+Enter");
		await expect(button(page, "Copy 1 column")).toBeVisible();
		await expect(named(page)).toHaveText(["class"]);
		// The order has stayed, and the same key lets go of it.
		await expect(table(page).locator("[aria-sort$=ending]")).toHaveCount(0);
		await isHere(page, "class");
		await keys(page, "ControlOrMeta+Enter");
		await expect(taken(page)).toHaveCount(0);
		// A name has no row that could be taken: nothing else comes of it.
		await keys(page, "Shift+Space", "Shift+Enter");
		await page.waitForTimeout(150);
		await expect(table(page).locator("[aria-sort$=ending]")).toHaveCount(0);
		await keys(page, "Control+Space");
		await expect(named(page)).toHaveText(["class"]);
		// And from there on to others.
		await keys(page, "ArrowRight", "ArrowRight", "ControlOrMeta+Enter");
		await expect(named(page)).toHaveText(["class", "log2FoldChange"]);
		await keys(page, "Shift+ArrowRight");
		await expect(named(page)).toHaveText(["class", "log2FoldChange", "lfcSE"]);
		await isHere(page, "lfcSE");
		await keys(page, "ArrowLeft", "ArrowLeft", "ArrowLeft");

		await keys(page, "Escape", "ArrowDown", "Shift+ArrowDown", "Shift+F8");
		await expect(spoken(page)).toContainText("The next block is added");
		await keys(page, "ArrowDown", "ArrowDown", "ArrowRight");
		await expect(taken(page)).toHaveCount(2);
		await keys(page, "Shift+ArrowRight");
		await expect(button(page, "Copy 4 cells")).toBeVisible();
		await expect(taken(page)).toHaveText([
			"miRNA",
			"lncRNA",
			"9.801",
			"1.50993",
		]);
		await keys(page, "Shift+ArrowLeft");
		await expect(button(page, "Copy 3 cells")).toBeVisible();
		await keys(page, "ControlOrMeta+Enter");
		await expect(button(page, "Copy 2 cells")).toBeVisible();
		// Without it the next arrow begins anew.
		await keys(page, "ArrowDown");
		await expect(taken(page)).toHaveText(["773.309"]);
	});

	test("a block that has become the same as another has one line round it", async ({
		page,
	}) => {
		await table(page).focus();
		await keys(page, "ArrowDown", "Shift+ArrowDown", "Shift+F8");
		await keys(page, "Shift+ArrowUp");
		await expect(button(page, "Copy 2 cells")).toBeVisible();
		await expect.poll(() => lines(page)).toEqual(["trl", "rbl"]);
	});

	test("Escape takes back what is being drawn", async ({ page }) => {
		await page.mouse.click(...(await middle(page, 2, 1)));
		await drags(page, [3, 3], [5, 6]);
		await expect(button(page, "Copy 12 cells")).toBeVisible();
		await keys(page, "Escape");
		await expect(taken(page)).toHaveText(["lncRNA"]);
		await isHere(page, "lncRNA");
		// The button is still held: nothing more comes of it.
		await page.mouse.move(...(await middle(page, 6, 7)));
		await page.mouse.up();
		await expect(taken(page)).toHaveText(["lncRNA"]);
	});

	test("on a Mac Ctrl and a press is the other button", async ({ page }) => {
		await page.addInitScript(() =>
			Object.defineProperty(navigator, "platform", { value: "MacIntel" }),
		);
		await opens(page);
		await page.keyboard.down("Control");
		await page.mouse.click(...(await middle(page, 2, 1)));
		await page.keyboard.up("Control");
		await column(page, "class").dispatchEvent("click", { ctrlKey: true });
		await page.waitForTimeout(150);
		await expect(taken(page)).toHaveCount(0);
		await expect(table(page).locator("[aria-sort$=ending]")).toHaveCount(0);
		await page.keyboard.down("Meta");
		await page.mouse.click(...(await middle(page, 2, 1)));
		await page.mouse.click(...(await middle(page, 2, 3)));
		await page.keyboard.up("Meta");
		await expect(taken(page)).toHaveText(["lncRNA", "miRNA"]);
	});

	test("a drag from a name takes the cells under it with the names, and along the names whole columns", async ({
		page,
	}) => {
		const at = async (name: string, x = 0.5) => {
			const box = await column(page, name).boundingBox();
			if (!box) throw new Error("no such name");
			return [box.x + box.width * x, box.y + box.height / 2] as const;
		};
		await page.mouse.move(...(await at("class")));
		await page.mouse.down();
		// A hand that is not quite still draws nothing.
		const [x, y] = await at("class");
		await page.mouse.move(x + 3, y + 2);
		await expect(taken(page)).toHaveCount(0);
		await page.mouse.move(...(await middle(page, 3, 1)), { steps: 4 });
		await expect(named(page)).toHaveText(["class", "baseMean"]);
		await expect(taken(page)).toHaveCount(4);
		await expect(button(page, "Copy 4 cells")).toBeVisible();
		await page.mouse.up();
		// One line goes round all of it, the names too.
		await expect.poll(() => lines(page, "columnheader")).toEqual(["tl", "tr"]);
		await expect.poll(() => lines(page)).toEqual(["l", "r", "bl", "rb"]);
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("4 cells copied");
		expect(await pasted(page)).toBe(
			"class\tbaseMean\nmiRNA\t21751.32\nlncRNA\t22361.586",
		);
		// Nothing was put in order by it, also where a browser gives the name its press.
		await column(page, "class").dispatchEvent("click");
		await page.waitForTimeout(150);
		await expect(table(page).locator("[aria-sort$=ending]")).toHaveCount(0);
		// At the foot of a name a hand can stray into the row under it: that is still a press.
		const box = await column(page, "stat").boundingBox();
		if (!box) throw new Error("no such name");
		await page.mouse.move(box.x + 30, box.y + box.height - 1);
		await page.mouse.down();
		await page.mouse.move(box.x + 31, box.y + box.height + 2);
		await page.waitForTimeout(50);
		await expect(named(page)).toHaveText(["class", "baseMean"]);
		await page.mouse.up();
		await page.mouse.move(...(await at("lfcSE")));
		await page.mouse.down();
		await page.mouse.move(...(await at("baseMean")), { steps: 4 });
		await page.mouse.up();
		await expect(named(page)).toHaveText([
			"baseMean",
			"log2FoldChange",
			"lfcSE",
		]);
		await expect(button(page, "Copy 3 columns")).toBeVisible();
		await page.waitForTimeout(150);
		await expect(table(page).locator("[aria-sort$=ending]")).toHaveCount(0);
		// With Shift they go on, and a press alone puts the rows in order as ever.
		await column(page, "pvalue").click({ modifiers: ["Shift"] });
		await expect(button(page, "Copy 3 columns")).toBeVisible();
		await expect(named(page)).toHaveText(["lfcSE", "stat", "pvalue"]);
		await page.mouse.click(...(await middle(page, 2, 2)));
		await column(page, "log2FoldChange").click({ modifiers: ["Shift"] });
		await expect(named(page)).toHaveText([
			"class",
			"baseMean",
			"log2FoldChange",
		]);
		await column(page, "class").click();
		await expect(spoken(page)).toContainText("By class, ascending");
	});

	test("the line goes round all that is copied, whatever it was made of", async ({
		page,
	}) => {
		await drags(page, [1, 1], [3, 3]);
		await page.mouse.up();
		await page.keyboard.down("ControlOrMeta");
		await page.mouse.click(...(await middle(page, 2, 2)));
		await page.keyboard.up("ControlOrMeta");
		await expect
			.poll(() => lines(page))
			.toEqual(["tl", "tb", "tr", "rl", "rl", "bl", "tb", "rb"]);
		// The first column stays while the others go by under it: there is no edge between them.
		await page.mouse.move(...(await middle(page, 3, 5)));
		await page.mouse.wheel(150, 0);
		await expect(column(page, "class")).toHaveCount(0);
		await expect
			.poll(() => lines(page))
			.toEqual(["tl", "tr", "rl", "r", "bl", "rb"]);
		// Where the pane ends the block goes on.
		await keys(page, "Escape");
		await drags(page, [8, 1], [9, 2]);
		await page.mouse.up();
		await expect(button(page, "Copy 4 cells")).toBeVisible();
		await expect.poll(() => lines(page)).toEqual(["tl", "t", "bl", "b"]);
		// Two blocks side by side are one.
		await keys(page, "Escape");
		await page.mouse.wheel(-150, 0);
		await drags(page, [1, 0], [1, 1]);
		await page.mouse.up();
		await page.keyboard.down("ControlOrMeta");
		await drags(page, [2, 0], [2, 1]);
		await page.mouse.up();
		await page.keyboard.up("ControlOrMeta");
		await expect.poll(() => lines(page)).toEqual(["tl", "tr", "bl", "rb"]);
	});

	test("rows stay taken when others are looked for, when all are there again, and in another order", async ({
		page,
	}) => {
		const rows = (...all: number[]) =>
			expect
				.poll(async () => {
					await keys(page, "ControlOrMeta+c");
					const lines = (await pasted(page)).split("\n");
					return lines.slice(1).map((line) => Number(line.slice(4, 8)));
				}, {})
				.toEqual(all);
		const adds = async (n: number) =>
			numbers(page)
				.nth(n)
				.click({ modifiers: ["ControlOrMeta"] });
		await numbers(page).nth(1).click();
		await field(page).fill("snoRNA");
		await expect(spoken(page)).toContainText("rows with snoRNA");
		// That one is none of them: it waits.
		await expect(taken(page)).toHaveCount(0);
		for (const n of [0, 1, 3]) await adds(n);
		await expect(button(page, "Copy 3 rows")).toBeVisible();
		const found = (await numbers(page).allTextContents()).map(Number);
		const [a, b, c] = [found[0], found[1], found[3]];
		await rows(a, b, c);
		await field(page).fill("");
		await expect(button(page, "Copy 4 rows")).toBeVisible();
		await rows(2, a, b, c);
		await column(page, "baseMean").click();
		await expect(spoken(page)).toContainText("By baseMean, ascending");
		await expect(button(page, "Copy 4 rows")).toBeVisible();
		await expect
			.poll(async () => {
				await keys(page, "ControlOrMeta+c");
				const lines = (await pasted(page)).split("\n").slice(1);
				return lines.map((line) => line.slice(0, 7)).sort();
			})
			.toEqual(
				[2, a, b, c].map((row) => `RNA-${String(row).padStart(3, "0")}`),
			);
		// Whoever takes something else has let go of all of them, also of those that wait.
		await field(page).fill("rna-77");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "111");
		await page.mouse.click(...(await middle(page, 2, 2)));
		await keys(page, "Escape");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(button(page, "Copy 1 cell")).toBeVisible();
	});

	test("rows that wait are taken with the others through any order, and too many are not dropped in silence", async ({
		page,
	}) => {
		await numbers(page).nth(1).click();
		await field(page).fill("rna-4711");
		await expect(numbers(page)).toHaveText(["4711"]);
		await numbers(page)
			.first()
			.click({ modifiers: ["ControlOrMeta"] });
		await column(page, "stat").click();
		await expect(spoken(page)).toContainText("By stat, ascending");
		await field(page).fill("");
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		// One of them is found and the other one waits; and then both do.
		for (const [find, row] of [
			["rna-4711", "4711"],
			["rna-12345", "12345"],
		]) {
			await field(page).fill(find);
			await expect(numbers(page)).toHaveText([row]);
			await column(page, "stat").click();
			await expect(spoken(page)).toContainText("By stat, descending");
			await field(page).fill("");
			await expect(button(page, "Copy 2 rows")).toBeVisible();
			await column(page, "stat").click();
			await column(page, "stat").click();
			await expect(numbers(page)).not.toHaveText([row]);
			await expect(column(page, "stat")).toHaveAttribute(
				"aria-sort",
				"ascending",
			);
			await expect(button(page, "Copy 2 rows")).toBeVisible();
		}
		await column(page, "stat").click();
		await column(page, "stat").click();
		await expect(spoken(page)).toContainText("In the order of the file");
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		await expect(taken(page).first()).toHaveText("RNA-002");
		await keys(page, "ControlOrMeta+c");
		await expect
			.poll(async () =>
				(await pasted(page)).split("\n").map((one) => one.slice(0, 8)),
			)
			.toEqual(["rna_id\tc", "RNA-002\t", "RNA-4711"]);
		// As many as are found here are not kept; and it is said.
		await field(page).fill("riboswitch");
		await expect(spoken(page)).toContainText("2,496 rows with riboswitch");
		await page.locator("[data-slot=table-corner]").click();
		await expect(button(page, "Copy 2,496 rows")).toBeVisible();
		await column(page, "stat").click();
		await expect(spoken(page)).toContainText("By stat, ascending");
		await expect(button(page, "Copy 2,496 rows")).toBeVisible();
		await page.waitForTimeout(200);
		expect(await few(page).count()).toBe(0);
		await field(page).fill("");
		await expect(few(page)).toBeVisible();
		await expect(taken(page)).toHaveCount(0);
	});

	test("rows that are too many to wait are there again with all of them, and it is said where they are not", async ({
		page,
	}) => {
		await numbers(page).nth(1).click();
		await keys(page, "ControlOrMeta+Shift+ArrowDown");
		await expect(button(page, "Copy 12,479 rows")).toBeVisible();
		await field(page).fill("rna-4711");
		await expect(numbers(page)).toHaveText(["4711"]);
		await field(page).fill("");
		await expect(button(page, "Copy 12,479 rows")).toBeVisible();
		// Also for who adds one of the rows that they have found, and so is there.
		await field(page).fill("rna-4711");
		await expect(numbers(page)).toHaveText(["4711"]);
		await numbers(page)
			.first()
			.click({ modifiers: ["ControlOrMeta"] });
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await field(page).fill("");
		await expect(button(page, "Copy 12,479 rows")).toBeVisible();
		await page.waitForTimeout(200);
		expect(await few(page).count()).toBe(0);
		// A row that waits stays where so many are taken beside it.
		await table(page).focus();
		await keys(page, "ControlOrMeta+ArrowUp");
		await numbers(page).nth(1).click();
		await field(page).fill("riboswitch");
		await expect(spoken(page)).toContainText("2,496 rows with riboswitch");
		await numbers(page)
			.nth(1)
			.click({ modifiers: ["ControlOrMeta"] });
		await keys(page, "ControlOrMeta+Shift+ArrowDown");
		await expect(button(page, "Copy 2,495 rows")).toBeVisible();
		await column(page, "stat").click();
		await expect(few(page)).toBeVisible();
		await expect(button(page, "Copy")).toBeHidden();
		await field(page).fill("");
		await expect(button(page, "Copy 1 row")).toBeVisible();
	});

	test("a column that is found by its name leaves everything as it is, however slowly it is typed", async ({
		page,
	}) => {
		await draws(page);
		await finds(page, "b", "2,496 rows with b");
		await finds(page, "baseMean", "1 column named baseMean");
		await expect(taken(page)).toHaveCount(9);
		await finds(page, "", "12,480 rows");
		await expect(taken(page)).toHaveCount(9);
		// And what is taken there stays through the next search.
		await finds(page, "lfcSE", "1 column named lfcSE");
		await draws(page);
		await finds(page, "rna-4711", "1 row with rna-4711");
		await field(page).fill("");
		await expect(taken(page)).toHaveCount(9);
		// Who has gone to a row that was found is still at it.
		await finds(page, "rna-201", "11 rows with rna-201");
		await keys(page, "Enter");
		await isHere(page, "RNA-201");
		await finds(page, "class", "1 column named class");
		await expect(numbers(page).filter({ hasText: /^201$/ })).toBeVisible();
		await isHere(page, "lncRNA");
		await keys(page, "Enter");
		await expect(spoken(page)).toContainText("201 of 12,480 rows");
		await field(page).fill("");
		await expect(table(page).locator("mark")).toHaveCount(0);
	});

	test("rows that are added from a search come without the cell where somebody was, and leave a block that was taken", async ({
		page,
	}) => {
		const adds = async () => {
			await field(page).fill("rna-20");
			await expect(table(page)).toHaveAttribute("aria-rowcount", "111");
			await numbers(page)
				.nth(2)
				.click({ modifiers: ["ControlOrMeta"] });
		};
		const empties = async () => {
			await field(page).fill("");
			await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		};
		await page.mouse.click(...(await middle(page, 2, 2)));
		await adds();
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await empties();
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await keys(page, "ControlOrMeta+c");
		await expect
			.poll(async () => (await pasted(page)).split("\n").length)
			.toBe(2);
		// Who adds one and takes it back has changed nothing.
		await table(page).focus();
		await keys(page, "ControlOrMeta+ArrowUp");
		await draws(page);
		await adds();
		await numbers(page)
			.nth(2)
			.click({ modifiers: ["ControlOrMeta"] });
		await expect(button(page, "Copy 1 row")).toBeHidden();
		await empties();
		await expect(button(page, "Copy 9 cells")).toBeVisible();
	});

	test("what was let go of among the rows that were found does not come back, and whole columns do", async ({
		page,
	}) => {
		const lets = async (find: string, count: string, nth: number) => {
			await field(page).fill(find);
			await expect(table(page)).toHaveAttribute("aria-rowcount", count);
			await numbers(page)
				.nth(nth)
				.click({ modifiers: ["ControlOrMeta"] });
		};
		const empties = async () => {
			await field(page).fill("");
			await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		};
		// Rows that were taken as cells, from the first one to the last.
		await page.mouse.click(...(await middle(page, 1, 1)));
		await keys(page, "Shift+End", "Shift+ArrowDown", "Shift+ArrowDown");
		await expect(button(page, "Copy 3 rows")).toBeVisible();
		await lets("rna-00", "10", 2);
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		await empties();
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		// Whole columns, and a row that is added and let go of again.
		await table(page).focus();
		await keys(page, "Escape");
		for (const name of ["pvalue", "padj"])
			await column(page, name).click({ modifiers: ["ControlOrMeta"] });
		await expect(button(page, "Copy 2 columns")).toBeVisible();
		await lets("rna-20", "111", 2);
		await numbers(page)
			.nth(2)
			.click({ modifiers: ["ControlOrMeta"] });
		await empties();
		await expect(button(page, "Copy 2 columns")).toBeVisible();
	});

	test("what Shift takes back among the rows that were found does not come back, nor do whole columns go with another order", async ({
		page,
	}) => {
		const shows = async (find: string, count: string) => {
			await field(page).fill(find);
			await expect(table(page)).toHaveAttribute("aria-rowcount", count);
		};
		await numbers(page).nth(1).click();
		await numbers(page)
			.nth(3)
			.click({ modifiers: ["Shift"] });
		await shows("rna-00", "10");
		await numbers(page)
			.nth(2)
			.click({ modifiers: ["Shift"] });
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		await shows("", "12481");
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		await table(page).focus();
		await keys(page, "Escape");
		for (const name of ["class", "baseMean"])
			await column(page, name).click({ modifiers: ["ControlOrMeta"] });
		await shows("rna-20", "111");
		for (let n = 0; n < 2; n++)
			await numbers(page)
				.nth(2)
				.click({ modifiers: ["ControlOrMeta"] });
		await column(page, "class").click();
		await expect(spoken(page)).toContainText("By class, ascending");
		await expect(button(page, "Copy 2 columns")).toBeVisible();
		await shows("", "12481");
		await expect(button(page, "Copy 2 columns")).toBeVisible();
	});

	test("a column that is let go of during a search stays away, also where all columns were taken by their names", async ({
		page,
	}) => {
		await opens(page, "=notes");
		await column(page, "Sample").click({ modifiers: ["ControlOrMeta"] });
		await column(page, "Kd").click({ modifiers: ["Shift"] });
		await expect(button(page, "Copy 30 rows")).toBeVisible();
		const all = await table(page).getAttribute("aria-rowcount");
		await field(page).fill("WT 1");
		await expect(table(page)).not.toHaveAttribute("aria-rowcount", all ?? "");
		await column(page, "Kd").click({ modifiers: ["ControlOrMeta"] });
		await expect(button(page, "Copy 2 columns")).toBeVisible();
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", all ?? "");
		await expect(button(page, "Copy 2 columns")).toBeVisible();
	});

	test("who takes a cell out of a whole column among the rows that were found is told that the rest of it goes", async ({
		page,
	}) => {
		for (const name of ["class", "baseMean"])
			await column(page, name).click({ modifiers: ["ControlOrMeta"] });
		await field(page).fill("rna-20");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "111");
		await page.keyboard.down("ControlOrMeta");
		await page.mouse.click(...(await middle(page, 2, 4)));
		await page.keyboard.up("ControlOrMeta");
		await expect(button(page, "Copy 219 cells")).toBeVisible();
		const told = page.locator("[data-sonner-toast]");
		expect(await told.count()).toBe(0);
		await field(page).fill("");
		await expect(told).toContainText(
			"Only whole rows and columns stay selected through a search",
		);
		await expect(button(page, "Copy 1 column")).toBeVisible();
	});

	test("a block that was taken beside a column found by its name is there again after a word for rows", async ({
		page,
	}) => {
		await finds(page, "class", "1 column named class");
		await page.mouse.move(...(await middle(page, 2, 2)));
		await page.mouse.down();
		await page.mouse.move(...(await middle(page, 4, 3)), { steps: 3 });
		await page.mouse.up();
		await expect(button(page, "Copy 6 cells")).toBeVisible();
		await finds(page, "rna-20", "110 rows with rna-20");
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(button(page, "Copy 6 cells")).toBeVisible();
	});

	test("one cell alone goes along to a column that is found, so that what is copied is what somebody is on", async ({
		page,
	}) => {
		const isCopied = async () => {
			const at = (await here(page)) ?? "";
			expect(at).toMatch(/\S/);
			await expect(taken(page)).toHaveText([at]);
			await page.evaluate(() => navigator.clipboard.writeText("before"));
			await keys(page, "ControlOrMeta+c");
			await expect.poll(() => pasted(page)).toBe(at);
			return at;
		};
		await opens(page, "=wide");
		await page.mouse.click(...(await middle(page, 2, 2)));
		const began = await isCopied();
		await finds(page, "sample_590", "1 column named sample_590");
		const found = await isCopied();
		expect(found).not.toBe(began);
		await keys(page, "Enter");
		await expect(spoken(page)).toContainText("3 of 2,000 rows");
		expect(await isCopied()).toBe(found);
		// And back with them.
		await finds(page, "rna-20", "11 rows with rna-20");
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "2001");
		expect(await isCopied()).toBe(began);
		// Unless the next block is to be added to it.
		await table(page).focus();
		await keys(page, "Shift+F8");
		await finds(page, "sample_590", "1 column named sample_590");
		await expect(taken(page)).toHaveCount(0);
		await expect(button(page, "Copy 1 cell")).toBeVisible();
		await keys(page, "ControlOrMeta+c");
		await expect.poll(() => pasted(page)).toBe(began);
	});

	test("a column that is found by its name leaves also more rows than can wait, and the way back", async ({
		page,
	}) => {
		await numbers(page).nth(1).click();
		await keys(page, "ControlOrMeta+Shift+ArrowDown");
		const all = button(page, "Copy 12,479 rows");
		await expect(all).toBeVisible();
		await finds(page, "rna-47", "110 rows with rna-47");
		await finds(page, "rna-4711", "1 row with rna-4711");
		await finds(page, "baseMean", "1 column named baseMean");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(all).toBeVisible();
		await finds(page, "rna-4711", "1 row with rna-4711");
		await isSilent(page);
		await field(page).fill("");
		await expect(all).toBeVisible();
		await isSilent(page);
		// And where all rows are there again nothing is left to be said.
		await finds(page, "rna-47", "110 rows with rna-47");
		await finds(page, "baseMean", "1 column named baseMean");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(all).toBeVisible();
		for (const [row, size] of [
			[2, "12,478 rows"],
			[2, "12,479 rows"],
			[3, "12,478 rows"],
		] as const) {
			await numbers(page)
				.nth(row)
				.click({ modifiers: ["ControlOrMeta"] });
			await expect(button(page, `Copy ${size}`)).toBeVisible();
		}
		await isSilent(page);
		// From a column that is far away somebody comes back to where they were.
		await opens(page, "=wide");
		await page.mouse.click(...(await middle(page, 2, 3)));
		const at = (await taken(page).textContent()) ?? "";
		await finds(page, "sample_59", "11 columns named sample_59");
		await expect(column(page, "sample_59")).toBeVisible();
		await keys(page, "Enter");
		await expect(spoken(page)).toContainText("4 of 2,000 rows");
		await finds(page, "rna-201", "1 row with rna-201");
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "2001");
		await expect(column(page, "sample_1")).toBeVisible();
		await isHere(page, at);
	});

	test("of more rows than can wait it is said when they are let go of, and not before", async ({
		page,
	}) => {
		const takesMany = async () => {
			await numbers(page).nth(1).click();
			await keys(page, "ControlOrMeta+Shift+ArrowDown", "ControlOrMeta+f");
			await page.keyboard.type("rna-4711");
			await expect(numbers(page)).toHaveText(["4711"]);
		};
		await takesMany();
		// Who takes something else knows what they do.
		await numbers(page).first().click();
		await isSilent(page);
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await table(page).focus();
		await keys(page, "ControlOrMeta+ArrowUp");
		await takesMany();
		await numbers(page)
			.first()
			.click({ modifiers: ["ControlOrMeta"] });
		await expect(button(page, "Copy 1 row")).toBeVisible();
		// A press that is given up lets go of nothing.
		const box = await numbers(page).first().boundingBox();
		await page.keyboard.down("ControlOrMeta");
		await page.mouse.move((box?.x ?? 0) + 8, (box?.y ?? 0) + 8);
		await page.mouse.down();
		await expect(taken(page)).toHaveCount(0);
		await isSilent(page);
		await page.keyboard.up("ControlOrMeta");
		await keys(page, "Escape");
		await page.mouse.up();
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await isSilent(page);
		await page.keyboard.down("ControlOrMeta");
		await page.mouse.down();
		await isSilent(page);
		await page.mouse.up();
		await page.keyboard.up("ControlOrMeta");
		await expect(few(page)).toBeVisible();
	});

	test("after a search that came to nothing rows are not let go of in silence", async ({
		page,
	}) => {
		const why = page.locator("main").getByText("cannot be read");
		await numbers(page).nth(1).click();
		await keys(page, "ControlOrMeta+Shift+ArrowDown");
		await expect(cells(page, 1).last()).toHaveText("RNA-12480");
		await fails(page, true);
		await field(page).fill("ribo");
		await expect(why).toBeVisible();
		await fails(page, false);
		await field(page).fill("");
		await expect(why).toHaveCount(0);
		await expect(button(page, "Copy 12,479 rows")).toBeVisible();
		await column(page, "stat").click();
		await expect(few(page)).toBeVisible();
	});

	test("while other rows are on their way Escape lets go of nothing", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await numbers(page).nth(1).click();
		await column(page, "stat").click();
		await keys(page, "Escape");
		await expect(spoken(page)).toContainText("By stat, ascending");
		await expect(button(page, "Copy 1 row")).toBeVisible();
		// Nor of what comes back when the field is empty again.
		await opens(page, "&file=slow");
		await page.mouse.click(...(await middle(page, 1, 1)));
		await page.keyboard.down("Shift");
		await page.mouse.click(...(await middle(page, 3, 3)));
		await page.keyboard.up("Shift");
		await expect(taken(page)).toHaveCount(9);
		await field(page).fill("rna-20");
		await expect(spoken(page)).toContainText("rows with rna-20");
		await numbers(page)
			.first()
			.click({ modifiers: ["ControlOrMeta"] });
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-busy", "true");
		await table(page).focus();
		await keys(page, "Escape");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		// With the row that was added, where somebody is now.
		await expect(button(page, "Copy 18 cells")).toBeVisible();
		await isHere(page, "16.764");
	});

	test("with the keys rows are gathered from several searches", async ({
		page,
	}) => {
		await table(page).focus();
		await keys(page, "ArrowDown", "Shift+Space");
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await keys(page, "ControlOrMeta+f");
		await page.keyboard.type("rna-4711");
		await expect(numbers(page)).toHaveText(["4711"]);
		await keys(page, "Shift+F8");
		await expect(spoken(page)).toContainText("The next block is added");
		await keys(page, "Enter", "ArrowDown", "Shift+Space");
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await keys(page, "ControlOrMeta+f", "Escape");
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		await table(page).focus();
		// What is taken already stays taken.
		await keys(page, "Shift+F8", "Shift+Space");
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		// Escape ends it, and everything stays. Nobody else hears of that key.
		await page.evaluate(() => {
			document.addEventListener("keydown", ({ key }) => {
				if (key === "Escape") document.title = "Escape";
			});
		});
		await keys(page, "Shift+F8", "ArrowDown");
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		await keys(page, "Escape");
		await expect(spoken(page)).toContainText("The next block is not added");
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		// Also in the field, where the word stays then.
		await field(page).fill("rna-4711");
		await expect(numbers(page)).toHaveText(["4711"]);
		await keys(page, "Shift+F8", "Escape");
		await expect(field(page)).toHaveValue("rna-4711");
		await keys(page, "Escape");
		await expect(field(page)).toHaveValue("");
		await expect(button(page, "Copy 2 rows")).toBeVisible();
		expect(await page.title()).not.toBe("Escape");
		await keys(page, "Escape");
		expect(await page.title()).toBe("Escape");
		await table(page).focus();
		// The next key is as always.
		await keys(page, "ArrowDown");
		await expect(button(page, "Copy 1 cell")).toBeVisible();
	});

	test("a button that was let go where nobody was told ends the drag", async ({
		page,
	}) => {
		await drags(page, [1, 1], [2, 2]);
		await expect(taken(page)).toHaveCount(4);
		const [x, y] = await middle(page, 3, 5);
		for (const buttons of [2, 1])
			await table(page).dispatchEvent("pointermove", {
				pointerId: 1,
				buttons,
				clientX: x,
				clientY: y,
			});
		await page.waitForTimeout(100);
		await expect(taken(page)).toHaveCount(4);
		await page.mouse.up();
	});

	test("names that are taken are let go of with the same drag", async ({
		page,
	}) => {
		await column(page, "class").click({ modifiers: ["Shift"] });
		await column(page, "log2FoldChange").click({ modifiers: ["Shift"] });
		await expect(named(page)).toHaveText([
			"class",
			"baseMean",
			"log2FoldChange",
		]);
		const from = await column(page, "baseMean").boundingBox();
		const to = await column(page, "log2FoldChange").boundingBox();
		if (!from || !to) throw new Error("no such name");
		await page.keyboard.down("ControlOrMeta");
		await page.mouse.move(from.x + 30, from.y + 10);
		await page.mouse.down();
		await page.mouse.move(to.x + 30, to.y + 10, { steps: 4 });
		await page.mouse.up();
		await page.keyboard.up("ControlOrMeta");
		await expect(named(page)).toHaveText(["class"]);
		await expect(table(page).locator("[aria-sort$=ending]")).toHaveCount(0);
	});

	test("a block is there again when somebody has only looked for something", async ({
		page,
	}) => {
		await drags(page, [2, 1], [4, 3]);
		await page.mouse.up();
		await field(page).fill("rna-77");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "111");
		await expect(taken(page)).toHaveCount(0);
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(taken(page)).toHaveCount(9);
		await expect(taken(page).first()).toHaveText("lncRNA");
		// Also after a second word, and after a look at what was found with the keys.
		for (const find of ["rna-20", "rna-201"]) {
			await field(page).fill(find);
			await expect(spoken(page)).toContainText(`rows with ${find}`);
		}
		await keys(page, "Tab", "Tab");
		await table(page).focus();
		await expect(taken(page)).toHaveCount(1);
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(taken(page)).toHaveCount(9);
		// A name that is looked for changes nothing of the rows.
		await field(page).fill("lfcse");
		await expect(spoken(page)).toContainText("1 column named lfcse");
		await expect(taken(page)).toHaveCount(9);
		await field(page).fill("");
		await expect(table(page).locator("mark")).toHaveCount(0);
		await expect(taken(page)).toHaveCount(9);
		// Unless they have let go of it meanwhile.
		await field(page).fill("rna-4711");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "2");
		await page.mouse.click(400, 300);
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		await expect(taken(page)).toHaveCount(0);
		// All rows are all rows in any order.
		await page.locator("[data-slot=table-corner]").click();
		await column(page, "stat").click();
		await expect(spoken(page)).toContainText("By stat, ascending");
		await expect(button(page, "Copy 12,480 rows")).toBeVisible();
	});

	test("what is drawn beyond an edge goes faster the longer it is held there", async ({
		page,
	}) => {
		const grid = await table(page).boundingBox();
		if (!grid) throw new Error("no table is drawn");
		await page.mouse.move(...(await middle(page, 1, 2)));
		await page.mouse.down();
		await page.mouse.move(grid.x + 100, grid.y + grid.height + 5, { steps: 3 });
		const at = async () => Number((await here(page))?.slice(4));
		const goes = async () => {
			const from = await at();
			await page.waitForTimeout(600);
			return (await at()) - from;
		};
		const first = await goes();
		await page.waitForTimeout(1500);
		expect(await goes()).toBeGreaterThan(2 * first);
		await page.mouse.up();
	});

	test("a press beside what stands over the table leaves the keys in it, and words there can be marked", async ({
		page,
	}) => {
		await page.mouse.click(...(await middle(page, 2, 2)));
		const strip = await whole(page).boundingBox();
		if (!strip) throw new Error("nothing is over the table");
		await page.mouse.click(strip.x - 6, strip.y + 2);
		await expect(table(page)).toBeFocused();
		await keys(page, "ArrowRight", "ArrowDown");
		await expect(whole(page)).toHaveText("9.801");
		await whole(page)
			.locator("p")
			.dblclick({ position: { x: 4, y: 8 } });
		await expect(whole(page)).toHaveText("9.801");
		const marked = await page.evaluate(() => getSelection()?.toString());
		expect(marked).toMatch(/^[\d.]+$/);
		await keys(page, "ControlOrMeta+c");
		expect(await pasted(page)).toBe(marked);
		await expect(spoken(page)).not.toContainText("copied");
		await keys(page, "ArrowDown");
		await expect(table(page)).toBeFocused();
		await expect(whole(page)).toHaveText("773.309");
	});

	test("the corner takes everything", async ({ page }) => {
		await page.locator("[data-slot=table-corner]").click();
		await expect(button(page, "Copy 12,480 rows")).toBeVisible();
		await isHere(page, "RNA-001");
	});
});

test.describe("finding", () => {
	test.beforeEach(({ page }) => opens(page));

	test("a number is found as it is shown", async ({ page }) => {
		await field(page).fill("1.49439e-6");
		await expect(cells(page, 1).first()).toHaveText("RNA-002");
		await expect(table(page).locator("mark")).toHaveText("1.49439e-6");
		// Also rounded, as in a text about it; then all of it is marked.
		await field(page).fill("0.8886");
		await expect(table(page).locator("mark").first()).toHaveText("0.8886");
		await field(page).fill("0.889");
		await expect(
			table(page).locator("mark", { hasText: "0.888602" }),
		).toBeVisible();
		// And as it begins in the file, digit after digit.
		for (const typed of ["0.8886016", "0.88860160"]) {
			await field(page).fill(typed);
			await expect(cells(page, 1)).toHaveText(["RNA-001"]);
			await expect(table(page).locator("mark")).toHaveText("0.888602");
		}
		// Other digits that nobody sees are not found.
		await field(page).fill("60160");
		await expect(table(page)).toContainText("No row has");
		// As a paper writes it.
		await field(page).fill("1.494 × 10⁻⁶");
		await expect(cells(page, 1)).toHaveText(["RNA-002"]);
	});

	test("the sign in the field belongs to it", async ({ page }) => {
		const box = await field(page).boundingBox();
		if (!box) throw new Error("no field");
		await page.mouse.click(box.x + 14, box.y + box.height / 2);
		await expect(field(page)).toBeFocused();
		// It stays where it is, whatever is taken.
		await page.mouse.click(...(await middle(page, 2, 2)));
		expect(await field(page).boundingBox()).toEqual(box);
		await numbers(page).nth(2).click();
		expect(await field(page).boundingBox()).toEqual(box);
	});

	test("a word that has room is not cut where it is found", async ({
		page,
	}) => {
		await field(page).fill("A-11411");
		await expect(cells(page, 1)).toHaveText(["RNA-11411"]);
		// Where it has none, as much of it is seen as there is room for.
		await field(page).fill("GUAUGAGCGCC");
		await expect(numbers(page).first()).toHaveText("3");
		const cell = cells(page, 9).first().locator("span");
		await expect(cell).toHaveText(/^….*GUAUGAGCGCC$/);
		const [room, width] = await cell.evaluate((at) => [
			at.parentElement?.clientWidth ?? 0,
			at.getBoundingClientRect().width,
		]);
		// Less than one more letter, beside what is kept free on both sides.
		expect(room - 20 - width).toBeLessThan(9);
	});

	test("a motif is found as DNA too", async ({ page }) => {
		await field(page).fill("gcagaccgt");
		await expect(table(page).locator("mark").first()).toHaveText("GCAGACCGU");
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
	});

	test("the next one is a key away, and the one before; after the last one comes the first", async ({
		page,
	}) => {
		await field(page).fill("RNA-77");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "111");
		await keys(page, "Enter");
		await isHere(page, "RNA-770");
		await keys(page, "ControlOrMeta+g");
		await isHere(page, "RNA-771");
		await keys(page, "F3", "F3");
		await isHere(page, "RNA-773");
		await keys(page, "Shift+F3");
		await isHere(page, "RNA-772");
		// From the field too, where one stays then: what comes is told.
		await keys(page, "ControlOrMeta+f", "Enter");
		await expect(taken(page)).toHaveText(["RNA-773"]);
		await expect(spoken(page)).toContainText("rna_id, RNA-773, 4 of 110 rows");
		await keys(page, "Enter", "Shift+Enter", "Shift+Enter");
		await expect(taken(page)).toHaveText(["RNA-772"]);
		await expect(field(page)).toBeFocused();
		// There it is copied too, unless something is marked in the field.
		await keys(page, "End", "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toBe("RNA-772");
		await keys(page, "ArrowDown");
		await expect(table(page)).toBeFocused();
		await isHere(page, "RNA-772");
		await keys(page, "ControlOrMeta+g");
		await isHere(page, "RNA-773");
		await keys(page, "ControlOrMeta+Home", "ControlOrMeta+Shift+g");
		await isHere(page, "RNA-7799");
		await keys(page, "ControlOrMeta+g");
		await isHere(page, "RNA-770");
		// Two of them in one row are two.
		await column(page, "rna_id").click();
		await field(page).fill("RNA");
		await expect(spoken(page)).toContainText("12,480 rows with RNA");
		await keys(page, "Enter");
		await isHere(page, "RNA-001");
		await keys(page, "F3");
		await isHere(page, "miRNA");
		await keys(page, "Shift+F3");
		await isHere(page, "RNA-001");
		await keys(page, "F3", "F3");
		await isHere(page, "RNA-002");
		await keys(page, "Shift+F3");
		await isHere(page, "miRNA");
	});

	test("whoever looks for a column and then for rows is back where they began", async ({
		page,
	}) => {
		await opens(page, "=wide");
		await page.mouse.move(...(await middle(page, 3, 4)));
		await page.mouse.wheel(0, 500 * ROW);
		await expect(cells(page, 1).first()).toHaveText("RNA-501");
		await page.mouse.click(...(await middle(page, 4, 2)));
		await field(page).fill("sample_59");
		await expect(spoken(page)).toContainText("columns named sample_59");
		await field(page).fill("rna-77");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "11");
		await keys(page, "Escape");
		await expect(cells(page, 1).first()).toHaveText("RNA-501");
		// To the side too.
		await expect(column(page, "sample_1")).toBeVisible();
		await table(page).focus();
		await isHere(page, await cells(page, 4).nth(2).textContent());
	});

	test("columns that were found are gone through as well", async ({ page }) => {
		await opens(page, "=wide");
		await field(page).fill("sample_59");
		await expect(spoken(page)).toContainText("11 columns named sample_59");
		await keys(page, "Enter");
		await expect(taken(page)).toHaveAttribute("aria-colindex", "61");
		await keys(page, "F3");
		await expect(taken(page)).toHaveAttribute("aria-colindex", "592");
		await keys(page, "Shift+F3", "Shift+F3");
		await expect(taken(page)).toHaveAttribute("aria-colindex", "601");
	});

	for (const theme of ["light", "dark"])
		test(`what was found can be read, also in a name that is quiet: ${theme}`, async ({
			page,
		}) => {
			await opens(page, `=wide&theme=${theme}`);
			await field(page).fill("sample");
			const mark = column(page, "sample_1").locator("mark");
			await expect(mark).toHaveText("sample");
			const wears = (name: string) =>
				mark.evaluate((mark, name) => {
					const probe = document.createElement("i");
					probe.style.color = `var(${name})`;
					mark.append(probe);
					const { color } = getComputedStyle(probe);
					probe.remove();
					const own = getComputedStyle(mark);
					return { color, of: [own.color, own.backgroundColor] };
				}, name);
			const ground = await wears("--found");
			expect(ground.of[1]).toBe(ground.color);
			const words = await wears("--chalk");
			expect(words.of[0]).toBe(words.color);
		});

	test("where it is beyond what is given of a cell, the cell is read as a whole", async ({
		page,
	}) => {
		await opens(page, "=long");
		const motif = TABLES.long.cells(4)[1].slice(3000, 3014);
		await field(page).fill(motif);
		await expect(table(page).locator("mark")).toHaveText(motif);
		await expect(numbers(page)).toHaveText(["5"]);
		await keys(page, "ArrowDown", "Enter");
		await expect(words(page).locator("mark")).toBeInViewport();
		const box = await words(page).boundingBox();
		const mark = await words(page).locator("mark").boundingBox();
		expect(mark?.y).toBeGreaterThanOrEqual(box?.y ?? 0);
		expect((mark?.y ?? 0) + 10).toBeLessThan(
			(box?.y ?? 0) + (box?.height ?? 0),
		);
	});

	test("where that row is not here yet, Enter goes to the cell that has it", async ({
		page,
	}) => {
		await opens(page, "=long&file=slow");
		const motif = TABLES.long.cells(4)[1].slice(3000, 3014);
		await field(page).fill(motif);
		await keys(page, "Enter");
		await expect(numbers(page)).toHaveText(["5"]);
		await expect(taken(page)).toHaveAttribute("aria-colindex", "3");
		await expect(taken(page)).toHaveText(/^….*$/);
	});

	test("for rows that are seen in part only these are read as a whole", async ({
		page,
	}) => {
		await opens(page, "=long");
		const motif = TABLES.long.cells(4)[1].slice(3000, 3014);
		await field(page).fill(motif);
		await expect(table(page).locator("mark")).toHaveText(motif);
		const all = (await asked(page)) as { limit?: number; whole?: boolean }[];
		expect(all.filter(({ whole }) => whole).map(({ limit }) => limit)).toEqual([
			1,
		]);
	});

	test("whoever has gone on is not taken to what they had looked for before", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await field(page).fill("RNA");
		await expect(spoken(page)).toContainText("12,480 rows with RNA");
		// The last one is far from here.
		await keys(page, "Shift+F3");
		await page.mouse.click(...(await middle(page, 2, 3)));
		await page.mouse.click(...(await middle(page, 3, 5)));
		await page.waitForTimeout(1600);
		await expect(taken(page)).toHaveCount(1);
		await expect(cells(page, 3).nth(5)).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		// Nor is it told to them that it could not be read.
		await page.mouse.click(...(await middle(page, 1, 0)));
		await fails(page, true);
		await keys(page, "Shift+F3");
		await page.mouse.click(...(await middle(page, 2, 3)));
		await page.mouse.click(...(await middle(page, 3, 5)));
		await page.waitForTimeout(1500);
		expect(await page.getByText("cannot be read").count()).toBe(0);
		await fails(page, false);
		// Who only looks further on stays there too.
		await page.mouse.click(...(await middle(page, 1, 0)));
		await keys(page, "Shift+F3");
		await page.mouse.wheel(0, 20 * ROW);
		await expect(cells(page, 1).first()).toHaveText("RNA-021");
		await page.waitForTimeout(1500);
		await expect(cells(page, 1).first()).toHaveText("RNA-021");
		await page.mouse.wheel(0, -20 * ROW);
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		await page.mouse.click(...(await middle(page, 3, 5)));
		// And while other rows are on their way the key does nothing.
		await column(page, "stat").click();
		await keys(page, "F3");
		await page.waitForTimeout(150);
		await expect(cells(page, 3).nth(5)).toHaveAttribute(
			"aria-selected",
			"true",
		);
	});

	test("columns that were found by their name are found in another order too", async ({
		page,
	}) => {
		await opens(page, "=wide");
		await field(page).fill("sample_59");
		await expect(spoken(page)).toContainText("11 columns named sample_59");
		await column(page, "sample_59").click();
		await expect(spoken(page)).toContainText("By sample_59, ascending");
		await expect(page.getByText("11 columns", { exact: true })).toBeVisible();
		await expect(table(page).locator("mark").first()).toHaveText("sample_59");
		// It stays in sight, and the key goes on from there.
		await expect(column(page, "sample_59")).toBeInViewport();
		await keys(page, "F3");
		await expect(taken(page)).toHaveAttribute("aria-colindex", "592");
		// Whoever sorts by the one that they have gone to stays with it.
		await column(page, "sample_590").click();
		await expect(spoken(page)).toContainText("By sample_590, ascending");
		await page.waitForTimeout(100);
		await expect(column(page, "sample_590")).toBeInViewport();
		await keys(page, "Shift+F3");
		await field(page).fill("");
		await expect(table(page).locator("mark")).toHaveCount(0);
		await expect(table(page).locator("[aria-sort=ascending]")).toHaveCount(0);
		await expect(column(page, "sample_59")).toBeInViewport();
	});

	test("after a failure the word in the field and the rows belong together", async ({
		page,
	}) => {
		const why = page.locator("main").getByText("cannot be read");
		await fails(page, true);
		await field(page).fill("ribo");
		await expect(why).toBeVisible();
		await fails(page, false);
		// An order is one of what stands in the field.
		await column(page, "stat").click();
		await expect(spoken(page)).toContainText("2,496 rows with ribo");
		await expect(why).toHaveCount(0);
		await expect(table(page).locator("mark").first()).toHaveText("ribo");
		// Also with the keys.
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await table(page).focus();
		await keys(page, "ControlOrMeta+ArrowUp", "ArrowUp");
		await isHere(page, "stat");
		await fails(page, true);
		await field(page).fill("ribo");
		await expect(why).toBeVisible();
		await fails(page, false);
		await table(page).focus();
		await keys(page, "Enter");
		await expect(why).toHaveCount(0);
		await expect(table(page).locator("mark").first()).toHaveText("ribo");
		// Columns that were found stay so where an order could not be made, and the rows can be taken.
		await opens(page, "=wide");
		await field(page).fill("sample_59");
		await expect(spoken(page)).toContainText("11 columns named sample_59");
		await fails(page, true);
		await column(page, "sample_59").click();
		await expect(why).toBeVisible();
		await expect(table(page).locator(".opacity-50")).toHaveCount(0);
		await page.mouse.click(...(await middle(page, 1, 2)));
		await expect(taken(page)).toHaveText("RNA-003");
		await expect(why).toHaveCount(0);
		// And where the word goes, so does the message.
		await column(page, "sample_59").click();
		await expect(why).toBeVisible();
		await field(page).fill("");
		await expect(why).toHaveCount(0);
		await expect(table(page).locator("mark")).toHaveCount(0);
	});

	test("what could not be found can be given up with Escape, and the rows from before are not copied for it", async ({
		page,
	}) => {
		await page.mouse.click(...(await middle(page, 2, 2)));
		await fails(page, true);
		await field(page).fill("ribo");
		await expect(
			page.locator("main").getByText("cannot be read"),
		).toBeVisible();
		await table(page).focus();
		await keys(page, "ControlOrMeta+c");
		await expect(
			page
				.locator("[data-sonner-toast]")
				.getByText("Not copied: these are still the rows from before."),
		).toBeVisible();
		await keys(page, "Escape");
		await expect(field(page)).toHaveValue("");
		await expect(page.locator("main").getByText("cannot be read")).toHaveCount(
			0,
		);
		await keys(page, "ArrowDown");
		await expect(taken(page)).toHaveText("miRNA");
	});

	test("a column is found by its name, and all rows stay", async ({ page }) => {
		await opens(page, "=wide");
		await field(page).fill("sample_250");
		await expect(spoken(page)).toContainText("1 column named sample_250");
		await expect(column(page, "sample_250")).toBeVisible();
		await expect(column(page, "sample_250").locator("mark")).toHaveText(
			"sample_250",
		);
		await expect(table(page)).toHaveAttribute("aria-rowcount", "2001");
		await expect(page.getByText("1 column", { exact: true })).toBeVisible();
		await keys(page, "Enter");
		await expect(field(page)).toBeFocused();
		await expect(taken(page)).toHaveAttribute("aria-colindex", "252");
		await button(page, "Show all rows").click();
		await expect(table(page).locator("mark")).toHaveCount(0);
	});

	test("what was found is brought into sight, and Enter goes there", async ({
		page,
	}) => {
		const motif = (await cells(page, 2).first().textContent()) && "GCAGACCGU";
		await field(page).fill(motif ?? "");
		await expect(table(page).locator("mark").first()).toBeVisible();
		await expect(table(page).locator("mark").first()).toHaveText("GCAGACCGU");
		await keys(page, "Enter");
		await expect(field(page)).toBeFocused();
		await expect(taken(page)).toHaveAttribute("aria-colindex", "10");
		// Also where Enter comes before the answer.
		await field(page).fill("riboswitch");
		await keys(page, "Enter");
		await expect(spoken(page)).toContainText("2,496 rows");
		await expect(taken(page)).toHaveText("riboswitch");
	});

	test("whoever has found a row stays with it among all of them", async ({
		page,
	}) => {
		await column(page, "baseMean").click();
		await expect(spoken(page)).toContainText("By baseMean");
		await field(page).fill("rna-4711");
		await expect(spoken(page)).toContainText("1 row with");
		await table(page).getByRole("rowheader").first().click();
		await button(page, "Show all rows").click();
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		// It is taken, and the keys are still in the column that was pressed.
		await expect(taken(page).first()).toHaveText("RNA-4711");
		await expect.poll(() => here(page)).toMatch(/^[\d.]+$/);
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await expect(cells(page, 1).first()).not.toHaveText("RNA-4711");
	});

	test("whoever only looks for something is back where they were", async ({
		page,
	}) => {
		await page.mouse.move(...(await middle(page, 3, 4)));
		await page.mouse.wheel(0, 3000 * ROW);
		await expect(cells(page, 1).first()).toHaveText("RNA-3001");
		await page.mouse.click(...(await middle(page, 4, 2)));
		await field(page).fill("rna-4711");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "2");
		await field(page).fill("rna-471");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12");
		await keys(page, "Escape");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(cells(page, 1).first()).toHaveText("RNA-3001");
		await table(page).focus();
		await isHere(page, await cells(page, 4).nth(2).textContent());
		// In another order that place is another one.
		await field(page).fill("rna-471");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12");
		await column(page, "class").click();
		await expect(spoken(page)).toContainText("By class");
		await field(page).fill("");
		await expect(table(page)).toHaveAttribute("aria-rowcount", "12481");
		await expect(cells(page, 2).first()).toHaveText("lncRNA");
		await expect(table(page).getByRole("row").nth(1)).toHaveAttribute(
			"aria-rowindex",
			"2",
		);
	});
});

test.describe("the cell that is read", () => {
	test.beforeEach(async ({ page }) => {
		await opens(page);
		await table(page).focus();
		await keys(page, "End", "Enter");
		await expect(page.getByRole("dialog")).toBeVisible();
	});

	test("is copied as a whole, or what is marked in it", async ({ page }) => {
		const all = (await words(page).textContent()) ?? "";
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toBe(all);
		await keys(page, "ControlOrMeta+a");
		expect(await page.evaluate(() => getSelection()?.toString())).toBe(all);
	});

	test("it is always the one with the keys: the next that was found, or none", async ({
		page,
	}) => {
		await opens(page, "=long");
		await field(page).fill("GGAUCC");
		await keys(page, "Enter");
		await expect(taken(page)).toHaveCount(1);
		await keys(page, "ArrowDown", "Enter");
		const first = await words(page).textContent();
		await keys(page, "ControlOrMeta+g");
		await expect(words(page)).not.toHaveText(first ?? "");
		// Both are read again: the cell itself can still be the one before.
		await expect
			.poll(
				async () =>
					(await words(page).textContent()) ===
					(await whole(page).textContent()),
			)
			.toBe(true);
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toBe(await words(page).textContent());
	});

	test("it fades where it goes on, and has room in a small window", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 360, height: 420 });
		await opens(page, "=long&width=340&height=380");
		await table(page).focus();
		await keys(page, "ArrowRight", "Enter");
		const box = await words(page).boundingBox();
		expect(box?.x).toBeGreaterThanOrEqual(0);
		expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(360);
		const at = words(page).locator("[tabindex='0']");
		const fades = () =>
			at.evaluate((at) =>
				[
					...getComputedStyle(at).maskImage.matchAll(
						/rgb\(0, 0, 0\) (?:calc\(100% - (\d+)px|(\d+)px|100%)/g,
					),
				].map(([, below, above]) => Number(below ?? above ?? 0)),
			);
		await expect.poll(fades).toEqual([0, 28]);
		await at.evaluate((at) => at.scrollBy(0, 300));
		await expect.poll(fades).toEqual([28, 28]);
		// Also when the rest of it comes only then.
		await expect.poll(() => at.textContent()).toMatch(/^[ACGU]{4000}$/);
		expect(await at.evaluate((at) => at.scrollTop)).toBe(300);
		await at.evaluate((at) => at.scrollBy(0, 99_999));
		await expect.poll(fades).toEqual([28, 0]);
	});

	test("the arrows go on to the next one", async ({ page }) => {
		const first = await words(page).textContent();
		await keys(page, "ArrowDown");
		await expect(words(page)).not.toHaveText(first ?? "");
		const second = await words(page).textContent();
		await keys(page, "Escape");
		await expect(table(page)).toBeFocused();
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toBe(second);
	});

	test("it goes with the rows that it lies over, and so does a drag", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await keys(page, "Tab");
		await page.mouse.dblclick(...(await middle(page, 7, 2)));
		await expect(words(page)).toBeVisible();
		await column(page, "stat").click();
		await expect(words(page)).toHaveCount(0);
		await expect(spoken(page)).toContainText("By stat, ascending");
		await expect(table(page).locator(".opacity-50")).toHaveCount(0);
		/** The keys stay where they are, and what is over the table too: so what is looked for comes after it, on any machine. */
		const types = (words: string) =>
			field(page).evaluate((field, words) => {
				// React looks at the value that the page's own setter was given.
				Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					"value",
				)?.set?.call(field, words);
				field.dispatchEvent(new Event("input", { bubbles: true }));
			}, words);
		await page.mouse.dblclick(...(await middle(page, 7, 2)));
		await expect(words(page)).toBeVisible();
		await types("RNA-0");
		await expect(words(page)).toHaveCount(0);
		await expect(spoken(page)).toContainText("rows with RNA-0");
		await expect(table(page).locator(".opacity-50")).toHaveCount(0);
		await drags(page, [1, 1], [2, 2]);
		await types("RNA");
		await expect(table(page).locator(".opacity-50")).toHaveCount(1);
		await page.mouse.move(...(await middle(page, 3, 4)));
		await page.waitForTimeout(100);
		await expect(taken(page)).toHaveCount(4);
		await expect(spoken(page)).toContainText("12,480 rows with RNA");
		await expect(table(page).locator(".opacity-50")).toHaveCount(0);
		await page.mouse.move(...(await middle(page, 3, 5)));
		await keys(page, "Escape");
		await page.mouse.up();
		await expect(taken(page)).toHaveCount(0);
	});

	test("it goes when the table moves, and when something is looked for", async ({
		page,
	}) => {
		await page.mouse.move(300, 250);
		await page.mouse.wheel(0, 200);
		await expect(words(page)).toHaveCount(0);
		await expect(table(page)).toBeFocused();
		await page.mouse.wheel(0, -200);
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		await keys(page, "Enter");
		await expect(words(page)).toBeVisible();
		await keys(page, "ControlOrMeta+f");
		await expect(words(page)).toHaveCount(0);
		await expect(field(page)).toBeFocused();
	});
});

test.describe("its place and its widths", () => {
	test.beforeEach(async ({ page }) => {
		await opens(page);
		await table(page).focus();
	});

	test("back at the first column one sees what is beside it", async ({
		page,
	}) => {
		for (const back of [
			"Home",
			"ControlOrMeta+ArrowLeft",
			"ControlOrMeta+Home",
		]) {
			await keys(page, "End");
			await expect(column(page, "class")).toHaveCount(0);
			await keys(page, back);
			await expect(column(page, "class")).toBeVisible();
			await isHere(page, "RNA-001");
		}
	});

	test("in a pane that gets smaller the cell with the keys stays in sight", async ({
		page,
	}) => {
		for (let i = 0; i < 9; i++) await keys(page, "ArrowDown");
		await isHere(page, "RNA-010");
		await page.setViewportSize({ width: 820, height: 260 });
		await expect.poll(() => cells(page, 1).count()).toBeLessThan(7);
		await isHere(page, "RNA-010");
	});

	test("a column is made wider with the keys too", async ({ page }) => {
		const wide = async () =>
			(await column(page, "class").boundingBox())?.width ?? 0;
		await keys(page, "ArrowRight", "ArrowUp");
		await isHere(page, "class");
		const before = await wide();
		await keys(page, "Alt+ArrowRight", "Alt+ArrowRight", "Alt+ArrowLeft");
		expect(await wide()).toBe(before + 16);
		await expect(spoken(page)).toContainText("pixels wide");
	});

	test("an edge that is held at the edge of the pane goes on", async ({
		page,
	}) => {
		await keys(page, "End");
		const edge = column(page, "sequence").locator("[data-slot=table-edge]");
		const box = await edge.boundingBox();
		const grid = await table(page).boundingBox();
		if (!box || !grid) throw new Error("the edge is not drawn");
		await page.mouse.move(box.x + 4, box.y + 10);
		await page.mouse.down();
		await page.mouse.move(grid.x + grid.width - 1, box.y + 10, { steps: 2 });
		await expect
			.poll(async () => (await column(page, "sequence").boundingBox())?.width)
			.toBeGreaterThan(400);
		// The edge stays in sight meanwhile.
		const now = await edge.boundingBox();
		expect((now?.x ?? 0) + 8).toBeLessThanOrEqual(grid.x + grid.width);
		await page.mouse.up();
	});

	test("the edge of a column is held on either side of its line, and Escape gives back the width", async ({
		page,
	}) => {
		const wide = async () =>
			(await column(page, "class").boundingBox())?.width ?? 0;
		const before = await wide();
		const box = await column(page, "class").boundingBox();
		if (!box) throw new Error("the name is not drawn");
		const line = box.x + box.width;
		for (const beside of [-3, 3]) {
			await page.mouse.move(line + beside, box.y + 10);
			await page.mouse.down();
			await page.mouse.move(line + beside + 40, box.y + 10, { steps: 3 });
			await expect
				.poll(async () => Math.abs((await wide()) - before - 40))
				.toBeLessThan(2);
			await keys(page, "Escape");
			await expect.poll(wide).toBe(before);
			await page.mouse.move(line + beside + 80, box.y + 10);
			await page.mouse.up();
			await page.waitForTimeout(100);
			expect(await wide()).toBe(before);
		}
	});

	test("long texts have the room that nothing else needs", async ({ page }) => {
		await page.setViewportSize({ width: 1500, height: 420 });
		await opens(page);
		const wide = (await column(page, "sequence").boundingBox())?.width ?? 0;
		expect(wide).toBeGreaterThan(400);
		const grid = await table(page).boundingBox();
		const last = await column(page, "sequence").boundingBox();
		expect((last?.x ?? 0) + wide).toBeLessThanOrEqual(
			(grid?.x ?? 0) + (grid?.width ?? 0),
		);
		await expect(
			table(page).locator("..").locator("[data-slot=bar-across]"),
		).toHaveCount(0);
	});

	test("a name that is cut is there as a whole, for the pointer and for the keys", async ({
		page,
	}) => {
		await keys(page, "ArrowRight", "ArrowRight", "ArrowRight", "ArrowUp");
		for (let i = 0; i < 5; i++) await keys(page, "Alt+ArrowLeft");
		await expect(whole(page)).toHaveText("log2FoldChange");
		await column(page, "log2FoldChange").hover();
		await expect(page.locator("[data-slot=tooltip-content]")).toHaveText(
			/^log2FoldChange/,
		);
		await column(page, "stat").hover();
		await page.waitForTimeout(800);
		await expect(page.locator("[data-slot=tooltip-content]")).toHaveCount(0);
	});
});

test.describe("what is on its way", () => {
	test("rows that are not here yet are bars, and only where they take a while", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await page.mouse.move(...(await middle(page, 3, 4)));
		await page.mouse.wheel(0, 6000 * ROW);
		const late = table(page).locator("[data-slot=table-late]");
		// What comes at once never has them flash.
		await expect(late.first()).toHaveCSS("animation-delay", "0.3s");
		await expect(late.first()).toHaveCSS("opacity", "1");
		await expect(cells(page, 3).first()).toHaveAttribute("aria-busy", "true");
		await expect(cells(page, 1).first()).toHaveText("RNA-6001");
		await expect(late).toHaveCount(0);
	});

	test("the rows after those in sight are asked for before one comes to them", async ({
		page,
	}) => {
		await opens(page);
		await page.mouse.move(...(await middle(page, 3, 4)));
		await page.mouse.wheel(0, 130 * ROW);
		await expect
			.poll(async () => (await asked(page)).map(({ from }) => from))
			.toEqual([0, 200]);
	});

	test("a copy that takes a while is seen to the end, also where nothing is taken any more", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await table(page).focus();
		await keys(page, "ControlOrMeta+a", "ControlOrMeta+c");
		await expect(button(page, "Copying…")).toBeVisible();
		await keys(page, "Escape");
		await expect(taken(page)).toHaveCount(0);
		await expect(button(page, "Copying…")).toBeVisible();
		await expect(button(page, "Copied")).toBeVisible();
		await expect(spoken(page)).toContainText("12,480 rows copied");
		await expect(copies(page)).toHaveCount(0);
	});

	test("what is not taken any more is not said to be", async ({ page }) => {
		await opens(page);
		await table(page).focus();
		await keys(page, "Shift+ArrowDown", "Escape");
		await page.waitForTimeout(700);
		await expect(spoken(page)).not.toContainText("selected");
		await keys(page, "Shift+ArrowDown", "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("2 cells copied");
		await page.waitForTimeout(700);
		await expect(spoken(page)).not.toContainText("selected");
		await keys(page, "Shift+ArrowDown");
		await expect(spoken(page)).toContainText("3 cells selected");
	});

	test("without rows the keys are on the names", async ({ page }) => {
		await opens(page, "=empty");
		await table(page).focus();
		await isHere(page, "Sample");
		await keys(page, "ArrowRight");
		await isHere(page, "Reads");
	});

	test("with the system's own colours the names and numbers that are taken are seen too", async ({
		page,
	}) => {
		await page.emulateMedia({ forcedColors: "active" });
		await opens(page);
		await numbers(page).nth(1).click();
		const colour = (at: Locator) =>
			at.evaluate((one) => getComputedStyle(one).backgroundColor);
		const cell = await colour(taken(page).first());
		expect(cell).not.toBe(await colour(cells(page, 1).nth(4)));
		expect(await colour(column(page, "rna_id"))).toBe(cell);
		expect(await colour(numbers(page).nth(1))).toBe(cell);
	});
});
