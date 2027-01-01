// The table viewer on its development page (docs/design/design-system.md, section 6, "Viewers").
import { expect, type Page, test } from "@playwright/test";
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
const pasted = (page: Page) =>
	page.evaluate(() => navigator.clipboard.readText());

async function opens(page: Page, query = "") {
	await page.goto(`/?table${query}`);
	await expect(table(page)).toBeVisible({ timeout: 30_000 });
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
		await expect(button(page, "Copy")).toHaveAttribute("aria-disabled", "true");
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
		await expect(taken(page)).toHaveText(["1.04337e-17"]);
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
		const numbers = table(page).getByRole("rowheader");
		await numbers.nth(1).click();
		await expect(button(page, "Copy 1 row")).toBeVisible();
		await numbers.nth(4).click({ modifiers: ["Shift"] });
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
		await expect(spoken(page)).toContainText("By baseMean, up");
		await column(page, "baseMean").click();
		await expect(cells(page, 3).first()).toHaveText(/^9\d{4}\.\d$/);
		await expect(column(page, "baseMean")).toHaveAttribute(
			"aria-sort",
			"descending",
		);
		await column(page, "baseMean").click();
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		await expect(spoken(page)).toContainText("In the order of the file");
		await expect(table(page).locator("[aria-sort]")).toHaveCount(0);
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
		const words = page.getByRole("dialog");
		await page.mouse.dblclick(...(await middle(page, 1, 2)));
		await page.waitForTimeout(150);
		await expect(words).toHaveCount(0);
		await page.mouse.dblclick(...(await middle(page, 7, 2)));
		await expect(words).toHaveText("1.043369275596491e-17");
		await expect(words).toHaveAccessibleName("pvalue");
		await keys(page, "Escape");
		await expect(words).toHaveCount(0);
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
		expect(await wide()).toBe(56);
		await page.mouse.up();
		await page.mouse.move(box.x + 100, box.y + 10);
		expect(await wide()).toBe(56);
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
		await expect(spoken(page)).toContainText("By baseMean, up");
		await isHere(page, "baseMean");
		await keys(page, "Enter");
		await expect(spoken(page)).toContainText("By baseMean, down");
		await keys(page, "ArrowDown");
		await expect.poll(() => here(page)).toMatch(/^9\d{4}\.\d$/);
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
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
	});

	test("Enter reads a cell as a whole, and brings back one that is out of sight", async ({
		page,
	}) => {
		await keys(page, "ArrowDown", "End", "Enter");
		const words = page.getByRole("dialog");
		await expect(words).toHaveText(/^[ACGU]{40,}$/);
		await keys(page, "Escape");
		await expect(words).toHaveCount(0);
		await page.mouse.move(400, 200);
		await page.mouse.wheel(0, 4000);
		await expect(cells(page, 1).first()).not.toHaveText("RNA-001");
		await isHere(page, null);
		await keys(page, "Enter");
		await expect.poll(() => here(page)).toMatch(/^[ACGU]{40,}$/);
		await expect(words).toHaveCount(0);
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
			page.getByText("Not copied: 27,000,000 cells are too many at once."),
		).toBeVisible();
	});

	test("a formula is copied as text", async ({ page }) => {
		await opens(page, "=small");
		await page.mouse.click(...(await middle(page, 1, 2)));
		await keys(page, "ControlOrMeta+c");
		await expect(spoken(page)).toContainText("1 cell copied");
		expect(await pasted(page)).toBe("'=SUM(B1:B2)");
	});

	test("a column without a name has one here", async ({ page }) => {
		await opens(page, "=small");
		await expect(column(page, "Column 3")).toBeVisible();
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
		await expect(button(page, "Copy")).toHaveAttribute("aria-disabled", "true");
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
		await column(page, "baseMean").click();
		await expect(column(page, "baseMean")).toHaveAttribute(
			"aria-sort",
			"ascending",
		);
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		const rows = table(page).getByRole("row").filter({ hasText: "RNA-001" });
		await expect(rows.locator("..")).toHaveCSS("opacity", "0.5");
		await expect(cells(page, 3).first()).toHaveText("1");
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
		await page.evaluate(() => {
			if (window.tableDev) window.tableDev.fails = true;
		});
		await keys(page, "ControlOrMeta+ArrowDown");
		await expect(
			page.getByText("The file is missing or cannot be read."),
		).toBeVisible();
		await page.evaluate(() => {
			if (window.tableDev) window.tableDev.fails = false;
		});
		await button(page, "Read it again").click();
		await isHere(page, "RNA-12480");
		await expect(
			page.getByText("The file is missing or cannot be read."),
		).toHaveCount(0);
		await expect(table(page)).toBeFocused();
	});

	test("an order that could not be made leaves the rows as they were", async ({
		page,
	}) => {
		await opens(page);
		await page.evaluate(() => {
			if (window.tableDev) window.tableDev.fails = true;
		});
		await column(page, "class").click();
		await expect(
			page.getByText("The file is missing or cannot be read.").first(),
		).toBeVisible();
		await expect(table(page).locator("[aria-sort]")).toHaveCount(0);
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
	});

	test("a file that has another version by now is read anew", async ({
		page,
	}) => {
		await opens(page);
		await page.evaluate(() => {
			if (window.tableDev) window.tableDev.version = 2;
		});
		await table(page).focus();
		await keys(page, "ControlOrMeta+ArrowDown");
		// From its beginning, as any file that is opened.
		await expect
			.poll(async () => (await asked(page)).map(({ from }) => from))
			.toEqual([0, 12_400, 0]);
		await expect(cells(page, 1).first()).toHaveText("RNA-001");
		await expect(table(page)).toBeFocused();
	});
});
