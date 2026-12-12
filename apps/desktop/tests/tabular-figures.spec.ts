import { expect, type Page, test } from "@playwright/test";
import { installFixture } from "../src/fixture/runtime";

// The page body's figures are the font's natural ones (the design system, section 4: names and prose keep their hyphens), so a
// column of numbers that must line up asks for tabular figures itself. These are the places of version 1 that hold numbers in
// a list or a column and did not.

async function importDataset(page: Page, name: string, csv: string) {
	await page.getByLabel("Dataset file").setInputFiles({
		name,
		mimeType: "text/csv",
		buffer: Buffer.from(csv),
	});
	await page
		.getByRole("button", { name: "Import dataset", exact: true })
		.click();
	await expect(
		page.getByRole("heading", { name: `${name} · Record preview` }),
	).toBeVisible();
}

async function open(page: Page) {
	await page.addInitScript(installFixture, {});
	await page.goto("/#projects");
	await page.getByLabel("New project name").fill("Figures project");
	await page
		.getByRole("button", { name: "Create project", exact: true })
		.click();
}

/** What the Target column of the record preview is drawn with. */
const targetColumn = (page: Page) =>
	page.evaluate(() => {
		const header = [...document.querySelectorAll("th")].find(
			(th) => th.textContent?.trim() === "Target",
		);
		if (!header?.parentElement) throw new Error("no Target column");
		const at = [...header.parentElement.children].indexOf(header);
		const table = header.closest("table") as HTMLTableElement;
		return [...table.querySelectorAll("tbody tr")].map((row) => {
			const style = getComputedStyle(row.children[at]);
			return {
				text: row.children[at].textContent?.trim(),
				figures: style.fontVariantNumeric,
				align: style.textAlign,
			};
		});
	});

test("the record preview's Target column lines up when every target is a number, and is plain when they are classes", async ({
	page,
}) => {
	await open(page);
	await importDataset(
		page,
		"scores.csv",
		"id,sequence,target\na,ACGUACGU,0.125\nb,CUGACUGA,-1.500\nc,GGCCGGCC,12.250",
	);
	const numbers = await targetColumn(page);
	expect(numbers.map((t) => t.text)).toEqual(["0.125", "-1.500", "12.250"]);
	for (const t of numbers) {
		expect(t.figures, t.text).toBe("tabular-nums");
		expect(["right", "end"], t.text).toContain(t.align);
	}

	// Classes are names: natural figures and hyphens, at the left.
	await page.getByLabel("Dataset file").setInputFiles({
		name: "classes.csv",
		mimeType: "text/csv",
		buffer: Buffer.from(
			"id,sequence,target\na,ACGUACGU,high-2\nb,CUGACUGA,low-1\nc,GGCCGGCC,high-2",
		),
	});
	await page
		.getByRole("button", { name: "Import dataset", exact: true })
		.click();
	await expect(
		page.getByRole("heading", { name: "classes.csv · Record preview" }),
	).toBeVisible();
	const classes = await targetColumn(page);
	expect(classes.map((t) => t.text)).toEqual(["high-2", "low-1", "high-2"]);
	for (const t of classes) {
		expect(t.figures, t.text).not.toBe("tabular-nums");
		expect(["left", "start"], t.text).toContain(t.align);
	}
});

test("the record counts in the dataset list line up", async ({ page }) => {
	await open(page);
	await importDataset(page, "one.csv", "id,sequence\na,ACGU");
	await importDataset(
		page,
		"many.csv",
		`id,sequence\n${Array.from({ length: 1204 }, (_, i) => `r${i},ACGU`).join("\n")}`,
	);
	await page.getByRole("combobox", { name: "Active dataset" }).click();
	const details = await page
		.getByRole("option")
		.locator("span.shrink-0")
		.evaluateAll((els) =>
			els.map((el) => ({
				text: el.textContent,
				figures: getComputedStyle(el).fontVariantNumeric,
			})),
		);
	expect(details.map((d) => d.text)).toEqual(
		expect.arrayContaining(["1 records", "1,204 records"]),
	);
	for (const d of details) expect(d.figures, d.text ?? "").toBe("tabular-nums");
});
