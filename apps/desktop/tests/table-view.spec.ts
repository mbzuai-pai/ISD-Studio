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
/** The cells of one column that are drawn, from the top. */
const cells = (page: Page, index: number) =>
	table(page).locator(`[role=gridcell][aria-colindex="${index}"]`);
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
const fails = (page: Page, fails: boolean) =>
	page.evaluate((fails) => {
		if (window.tableDev) window.tableDev.fails = fails;
	}, fails);
/** The names that are shaded. */
const named = (page: Page) =>
	table(page).locator("[role=columnheader][aria-selected=true]");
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
		await keys(page, "Enter");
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
		await keys(page, "Escape");
		await expect(taken(page)).toHaveCount(0);
		await keys(page, "Shift+Space", "Shift+ArrowDown");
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

	test("everything is taken and copied, also the rows that are not here", async ({
		page,
	}) => {
		await keys(page, "ControlOrMeta+a");
		await expect(spoken(page)).toContainText("12,480 rows taken");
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
		await expect(table(page)).toHaveAttribute("aria-colcount", "601");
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

	test("a column without a name has none here, and is called something for who listens", async ({
		page,
	}) => {
		await opens(page, "=small");
		await expect(column(page, "Column 3")).toBeVisible();
		await expect(column(page, "Column 3")).toHaveText("");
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
			page.getByText("The file is missing or cannot be read."),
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
						column: Number(cell.getAttribute("aria-colindex")) - 1,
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

	test("over the table a number is there as a whole or not at all, and a text as far as it goes", async ({
		page,
	}) => {
		await opens(page, "&width=420&height=300");
		await table(page).focus();
		await keys(page, "End", "ArrowLeft", "ArrowLeft", "ArrowDown", "ArrowDown");
		const isSeen = () =>
			whole(page).evaluate((at) => {
				const box = at.getBoundingClientRect();
				const words = at.lastElementChild?.getBoundingClientRect();
				return !!words && words.top < box.bottom && words.right <= box.right;
			});
		await expect(whole(page)).toHaveText("1.043369275596491e-17");
		expect(await isSeen()).toBe(true);
		for (const width of ["360px", "330px", "300px"]) {
			await page
				.locator("main")
				.evaluate((at, width) => at.style.setProperty("width", width), width);
			const isCut = await whole(page).evaluate((at) => {
				const box = at.getBoundingClientRect();
				const words = at.lastElementChild?.getBoundingClientRect();
				return (
					!!words && words.top < box.bottom - 1 && words.right > box.right + 1
				);
			});
			expect(isCut, width).toBe(false);
		}
		expect(await isSeen()).toBe(false);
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

	test("where nothing is taken the cell with the keys is copied", async ({
		page,
	}) => {
		await opens(page);
		await page.mouse.click(...(await middle(page, 2, 2)));
		await keys(page, "ArrowDown", "Escape");
		await expect(taken(page)).toHaveCount(0);
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toBe(await cells(page, 2).nth(3).textContent());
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
		// Pressed again a cell is let go, and a drag from there draws nothing.
		await page.keyboard.down("ControlOrMeta");
		await drags(page, [4, 1], [4, 2]);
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
		await expect(page.locator("[data-slot=table-round]")).toHaveCount(1);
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
		// Digits that nobody sees are not found.
		await field(page).fill("0.88860160");
		await expect(table(page)).toContainText("No row has");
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
		// From the field too.
		await keys(page, "ControlOrMeta+f", "Enter");
		await expect(table(page)).toBeFocused();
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
		await expect(taken(page)).toHaveAttribute("aria-colindex", "60");
		await keys(page, "F3");
		await expect(taken(page)).toHaveAttribute("aria-colindex", "591");
		await keys(page, "Shift+F3", "Shift+F3");
		await expect(taken(page)).toHaveAttribute("aria-colindex", "600");
	});

	test("where it is beyond what is given of a cell, the cell is read as a whole", async ({
		page,
	}) => {
		await opens(page, "=long");
		const motif = TABLES.long.cells(4)[1].slice(3000, 3014);
		await field(page).fill(motif);
		await expect(table(page).locator("mark")).toHaveText(motif);
		await expect(numbers(page)).toHaveText(["5"]);
		await keys(page, "Enter", "Enter");
		await expect(words(page).locator("mark")).toBeInViewport();
		const box = await words(page).boundingBox();
		const mark = await words(page).locator("mark").boundingBox();
		expect(mark?.y).toBeGreaterThanOrEqual(box?.y ?? 0);
		expect((mark?.y ?? 0) + 10).toBeLessThan(
			(box?.y ?? 0) + (box?.height ?? 0),
		);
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
		await expect(table(page)).toBeFocused();
		await expect(taken(page)).toHaveAttribute("aria-colindex", "251");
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
		await expect(table(page)).toBeFocused();
		await expect(taken(page)).toHaveAttribute("aria-colindex", "9");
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
		await expect(spoken(page)).not.toContainText("taken");
		await keys(page, "Shift+ArrowDown", "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("2 cells copied");
		await page.waitForTimeout(700);
		await expect(spoken(page)).not.toContainText("taken");
		await keys(page, "Shift+ArrowDown");
		await expect(spoken(page)).toContainText("3 cells taken");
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
