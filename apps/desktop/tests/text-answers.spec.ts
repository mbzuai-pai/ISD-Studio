// The text viewer where an answer comes late, in parts, or not at all: nobody loses what they have taken, or is taken from where they are.
import { expect, type Page, test } from "@playwright/test";
import { TEXTS } from "../src/viewers/text/dev/made";
import { DEV } from "./components-page";

/** It is being looked for, and there is no answer yet. */
const asks = async (page: Page, word: string) => {
	await field(page).fill(word);
	await expect
		.poll(() => page.evaluate(() => window.textDev?.asked.at(-1)?.find))
		.toBe(word);
};

test.use({
	baseURL: DEV,
	viewport: { width: 820, height: 420 },
	permissions: ["clipboard-read", "clipboard-write"],
});
const ROW = 18;
const text = (page: Page) => page.locator("[data-slot=text]");
const field = (page: Page) => page.getByRole("textbox");
const numbers = (page: Page) => text(page).locator("[data-slot=text-number]");
const hits = (page: Page) => text(page).locator("[data-slot=text-hit]");
const spoken = (page: Page) => page.locator("[data-slot=announcer]");
const said = (page: Page) => page.locator("[data-sonner-toast]");
const button = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name, exact: true });
const count = (page: Page) => field(page).locator("..");
const first = async (page: Page) =>
	Number(await numbers(page).first().textContent());
const inTest = (page: Page, change: object) =>
	page.evaluate((change) => {
		if (window.textDev) Object.assign(window.textDev, change);
	}, change);
const keys = async (page: Page, ...all: string[]) => {
	for (const key of all) await page.keyboard.press(key);
};
const COPY = "ControlOrMeta+c";
const pasted = (page: Page) =>
	page.evaluate(() => navigator.clipboard.readText());
async function opens(page: Page, query = "") {
	await page.goto(`/?text${query}`);
	await expect(numbers(page).first()).toBeVisible({ timeout: 30_000 });
	await page.evaluate(() => document.fonts.ready);
}
const comesBack = (page: Page) =>
	page.evaluate(() => window.dispatchEvent(new Event("focus")));
/** A double press in one row, held and drawn to another one. */
const draws = async (page: Page, from: number, to: number) => {
	const area = await text(page).boundingBox();
	if (!area) throw new Error("it is not there");
	const y = (row: number) => area.y + ROW / 2 + ROW * row;
	await page.mouse.move(area.x + 300, y(from));
	await page.mouse.down();
	await page.mouse.up();
	await page.mouse.down({ clickCount: 2 });
	await page.mouse.move(area.x + (to ? 400 : 90), y(to), { steps: 4 });
	await page.mouse.up({ clickCount: 2 });
};
/** Thirty thousand letters in quotes, of which two thousand come at first. */
const SEQUENCE = TEXTS.long.line(2);

/** How long each line is that is copied. */
const copies = async (page: Page) => {
	await page.evaluate(() => navigator.clipboard.writeText("nothing"));
	await page.keyboard.press("ControlOrMeta+c");
	const pasted = () => page.evaluate(() => navigator.clipboard.readText());
	await expect.poll(pasted, { timeout: 9000 }).not.toBe("nothing");
	return (await pasted()).split("\n").map((line) => line.length);
};
const wholes = (page: Page) =>
	page.evaluate(() =>
		window.textDev?.asked
			.filter(({ whole }) => whole)
			.map(({ from = 0 }) => from + 1),
	);

test.describe("what somebody takes", () => {
	for (const file of ["", "&file=slow"])
		test(`is all of a long word, also where they drew away from it${file && ", and where it comes late"}`, async ({
			page,
		}) => {
			await opens(page, `=long${file}`);
			const end = async () => (await pasted(page)).split("\n").at(-1)?.length;
			await draws(page, 2, 0);
			if (!file)
				await expect(
					button(page, /^Show all of line/).and(button(page, /line 3$/)),
				).toHaveCount(0);
			await keys(page, COPY);
			await expect.poll(end, { timeout: 9000 }).toBe(SEQUENCE.lastIndexOf('"'));
			await draws(page, 0, 2);
			await keys(page, COPY);
			await expect.poll(end, { timeout: 9000 }).toBeGreaterThan(30_000);
		});

	test("stays as it is when the answer to an older press comes", async ({
		page,
	}) => {
		await opens(page, "=long&file=slow");
		const area = await text(page).boundingBox();
		if (!area) throw new Error("it is not there");
		await page.mouse.dblclick(area.x + 300, area.y + ROW * 2.5);
		await keys(page, "Home");
		for (let i = 0; i < 4; i++) await keys(page, "Shift+ArrowRight");
		await keys(page, COPY);
		await expect
			.poll(() => pasted(page), { timeout: 9000 })
			.toBe(SEQUENCE.slice(0, 4));
		await expect(button(page, "Show all of line 3")).toHaveCount(0);
		await expect(button(page, "Copy 4 characters")).toBeVisible();
	});

	test("is said to be as much as it was when all of it had come", async ({
		page,
	}) => {
		await opens(page, "=long&file=slow");
		await text(page).focus();
		await keys(page, "ArrowDown", "ArrowDown", "Home", "ArrowRight");
		await keys(page, "Shift+End", COPY);
		await expect(spoken(page)).toContainText("copied", { timeout: 9000 });
		const long = (await pasted(page)).length;
		expect(long).toBe(SEQUENCE.length - 1);
		await expect(spoken(page)).toContainText(
			`${long.toLocaleString("en-US")} characters copied`,
		);
	});

	test("is counted whole before it is copied", async ({ page }) => {
		await opens(page, "=long&file=slow");
		await text(page).dblclick({ position: { x: 300, y: ROW * 2.5 } });
		await expect(button(page, /^Copy (29|30),\d{3} characters$/)).toBeVisible({
			timeout: 9000,
		});
	});

	test("is not dropped when what they looked for is found", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await field(page).fill("OutOfMemory");
		await expect
			.poll(() => page.evaluate(() => window.textDev?.asked.at(-1)?.find))
			.toBe("OutOfMemory");
		await numbers(page).nth(3).click();
		await expect(button(page, "Copy 1 line")).toBeVisible();
		// It is there, and they are at none.
		await expect(count(page)).toHaveText("1", { timeout: 9000 });
		await expect(button(page, "Copy 1 line")).toBeVisible();
		expect(await first(page)).toBe(1);
		// Enter takes them there.
		await field(page).press("Enter");
		await expect(hits(page)).toBeVisible({ timeout: 9000 });
	});

	test("is left by Enter, which takes them to what is found", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await asks(page, "OutOfMemory");
		await numbers(page).nth(3).click();
		await field(page).press("Enter");
		await expect(hits(page)).toBeVisible({ timeout: 9000 });
		const there = await first(page);
		expect(there).toBeGreaterThan(4000);
		// They did not only look, and are not brought back.
		await button(page, "Clear").click();
		await expect(hits(page)).toHaveCount(0);
		await page.waitForTimeout(300);
		expect(await first(page)).toBe(there);
		// Who goes elsewhere after that Enter stays there.
		await asks(page, "epoch 3 step 0/");
		await field(page).press("Enter");
		await numbers(page).nth(3).click();
		await expect(count(page)).toHaveText("1", { timeout: 9000 });
		expect(await first(page)).toBe(there);
	});

	test("goes where the lines are other ones by now", async ({ page }) => {
		await opens(page);
		await numbers(page).nth(3).click();
		await expect(button(page, "Copy 1 line")).toBeVisible();
		await inTest(page, { added: 3, readAs: "cp1252 lf" });
		await comesBack(page);
		await expect(button(page, "Copy all 4,210 lines")).toBeVisible();
	});

	test("is told in the tip where there is no room beside the sign", async ({
		page,
	}) => {
		await opens(page);
		await numbers(page).nth(3).click();
		const copy = button(page, "Copy 1 line");
		const tip = page.getByRole("tooltip");
		await copy.hover();
		await page.waitForTimeout(900);
		await expect(tip).toHaveCount(0);
		await page.setViewportSize({ width: 400, height: 420 });
		await text(page).hover();
		await copy.hover();
		await expect(tip).toContainText("Copy 1 line");
	});
});

test.describe("steps from one place to the next", () => {
	test("Enter goes there also before there is an answer, and the next word is only looked for", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await asks(page, "OutOfMemory");
		await field(page).press("Enter");
		await expect(hits(page)).toBeVisible({ timeout: 9000 });
		const there = await first(page);
		expect(there).toBeGreaterThan(4000);
		await field(page).fill("epoch 3 step 0/");
		await expect.poll(() => first(page), { timeout: 9000 }).toBeLessThan(200);
		await button(page, "Clear").click();
		await expect.poll(() => first(page), { timeout: 9000 }).toBe(there);
	});
	test("are as many as were pressed, also where the lines come late", async ({
		page,
	}) => {
		test.slow();
		await opens(page, "=huge&file=slow");
		await field(page).fill("of the");
		await expect(count(page)).toContainText("1/70,377", { timeout: 15_000 });
		// More than stand in the lines that come first.
		for (let i = 0; i < 20; i++) await field(page).press("Enter");
		await expect(count(page)).toContainText("21/70,377", { timeout: 30_000 });
	});

	test("end where somebody goes elsewhere", async ({ page }) => {
		test.slow();
		await opens(page, "=huge&file=slow");
		await field(page).fill("of the");
		await expect(count(page)).toContainText("1/70,377", { timeout: 15_000 });
		for (let i = 0; i < 20; i++) await field(page).press("Enter");
		const from = await first(page);
		await text(page).hover();
		await page.mouse.wheel(0, ROW * -30);
		await expect.poll(() => first(page)).toBeLessThan(from);
		const was = await first(page);
		await page.waitForTimeout(4000);
		expect(await first(page)).toBe(was);
	});
});

test.describe("what does not come", () => {
	test("is said, where a place that was found stands in it, and comes another time", async ({
		page,
	}) => {
		await opens(page, "=long");
		await inTest(page, { keeps: true });
		await field(page).fill("RNA-777");
		await expect(count(page)).toContainText("1/1");
		await expect(said(page)).toContainText(
			"The rest of this line did not come. The disk is not there.",
		);
		await expect(hits(page)).toHaveCount(0);
		await inTest(page, { keeps: false });
		await keys(page, "Escape");
		// Nobody empties the field and has the same words in it again within a moment.
		await page.waitForTimeout(200);
		await field(page).fill("RNA-777");
		await expect(hits(page)).toBeVisible();
	});

	test("is said, where the lines that have it are to be shown alone, or all again", async ({
		page,
	}) => {
		const errors: string[] = [];
		page.on("pageerror", (error) => errors.push(error.message));
		await opens(page, "=huge");
		await field(page).fill("warn");
		const only = button(page, "Only matching lines");
		await only.click({ timeout: 15_000 });
		await expect(only).toHaveAttribute("aria-pressed", "true");
		await expect(numbers(page).first()).not.toHaveText("1");
		await inTest(page, { fails: true });
		await text(page).hover();
		await page.mouse.wheel(0, ROW * 15_000);
		await expect(numbers(page)).toHaveCount(0);
		await only.click();
		await expect(said(page)).toContainText(
			"The file is missing or cannot be read.",
		);
		expect(errors).toEqual([]);
	});
});

test("from the end of a line that is never shown whole the keys go on", async ({
	page,
}) => {
	await opens(page, "=long");
	await text(page).focus();
	for (let i = 0; i < 4; i++) await keys(page, "ArrowDown");
	await keys(page, "End");
	const here = text(page)
		.locator("[data-slot=text-row]")
		.filter({ has: page.locator("[data-slot=text-here]") })
		.locator("[data-slot=text-number]");
	await expect(here).toHaveText("5");
	// The first ones can still wait for its rest.
	await expect(async () => {
		await keys(page, "ArrowRight");
		await expect(here).toHaveText("6", { timeout: 300 });
	}).toPass({ timeout: 5000 });
});

test("whoever takes the line that the field offers by the keys is in the text", async ({
	page,
}) => {
	await opens(page);
	await field(page).fill("2000");
	const offer = button(page, "Go to line 2,000");
	await offer.focus();
	await keys(page, "Enter");
	await expect(offer).toHaveCount(0);
	await expect(text(page)).toBeFocused();
});

test("whoever wants the rest of a line at the end of a file stays there", async ({
	page,
}) => {
	await opens(page, "=long");
	await button(page, "Wrap long lines").click();
	await text(page).hover();
	await page.mouse.wheel(0, 99_999);
	const more = button(page, /^Show all of line/).last();
	await expect(more).toBeVisible();
	const was = await first(page);
	await more.press("Enter");
	await expect(more).toHaveCount(0);
	await page.waitForTimeout(300);
	expect(await first(page)).toBe(was);
});

test.describe("a file is looked at again", () => {
	const looks = (page: Page) =>
		page.evaluate(
			() => window.textDev?.asked.filter(({ version }) => !version).length ?? 0,
		);
	test("every two seconds, also where it has always grown by the end of a look", async ({
		page,
	}) => {
		await opens(page, "&file=live");
		await inTest(page, { busy: true, asked: [] });
		await page.waitForTimeout(7000);
		expect(await looks(page)).toBeGreaterThan(1);
		expect(await looks(page)).toBeLessThan(5);
	});

	test("and as soon where it grows again after it stood still", async ({
		page,
	}) => {
		await opens(page);
		await inTest(page, { busy: true, asked: [] });
		await comesBack(page);
		await page.waitForTimeout(7000);
		expect(await looks(page)).toBeGreaterThan(2);
		expect(await looks(page)).toBeLessThan(6);
	});

	test("but not while nobody sees the window", async ({ page }) => {
		await opens(page, "&file=live");
		await page.evaluate(() =>
			Object.defineProperty(document, "hidden", { get: () => true }),
		);
		await page.waitForTimeout(600);
		const were = await looks(page);
		await page.waitForTimeout(5000);
		expect(await looks(page)).toBe(were);
	});
});

test.describe("who goes elsewhere before the answer", () => {
	test("of the matching lines alone, one that was taken is not another one when the next word is found", async ({
		page,
	}) => {
		test.slow();
		await opens(page, "&file=slow");
		await field(page).fill("epoch");
		await expect(count(page)).toContainText("/4,198", { timeout: 9000 });
		await button(page, "Only matching lines").click();
		await page.waitForTimeout(2500);
		await asks(page, "warn");
		const number = numbers(page).nth(4);
		const line = Number(await number.textContent());
		await number.click();
		await expect(button(page, "Copy 1 line")).toBeVisible();
		await expect(count(page)).toContainText("46", { timeout: 9000 });
		await page.waitForTimeout(2000);
		await page.evaluate(() => navigator.clipboard.writeText("nothing"));
		await text(page).focus();
		await page.keyboard.press("ControlOrMeta+c");
		await page.waitForTimeout(1500);
		// Either it is still that line, or nothing is taken any more.
		expect([TEXTS.log.line(line - 1), "nothing"]).toContain(
			(await page.evaluate(() => navigator.clipboard.readText())).trimEnd(),
		);
	});
	test("of the matching lines alone, whoever scrolls while the next word is looked for stays near", async ({
		page,
	}) => {
		test.slow();
		await opens(page, "&file=slow");
		await field(page).fill("epoch");
		await expect(count(page)).toContainText("/4,198", { timeout: 9000 });
		await button(page, "Only matching lines").click();
		await page.waitForTimeout(2500);
		await text(page).hover();
		await page.mouse.wheel(0, 18 * 1000);
		await page.waitForTimeout(2500);
		const was = await first(page);
		await asks(page, "warn");
		await page.mouse.wheel(0, 18 * 3);
		await expect(count(page)).toContainText("46", { timeout: 9000 });
		await page.waitForTimeout(2500);
		const all = (await numbers(page).allTextContents()).map(Number);
		expect(Math.min(...all.map((n) => Math.abs(n - was)))).toBeLessThan(200);
	});
	test("steps that waited do not go on from a mark that somebody pressed", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await field(page).fill("warn");
		await expect(count(page)).toContainText("1/46", { timeout: 9000 });
		await page.waitForTimeout(1500);
		const marks = page.locator("[data-slot=text-found]");
		const box = await marks.nth(24).boundingBox();
		if (!box) throw new Error("there is no mark");
		for (let i = 0; i < 20; i++) await field(page).press("Enter");
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await page.waitForTimeout(2000);
		const was = await count(page).textContent();
		await page.waitForTimeout(6000);
		expect(await count(page).textContent()).toBe(was);
	});
	test("nor from the end of the file, where somebody went meanwhile", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await field(page).fill("warn");
		await expect(count(page)).toContainText("1/46", { timeout: 9000 });
		for (let i = 0; i < 20; i++) await field(page).press("Enter");
		await button(page, "To the end").click();
		await expect.poll(() => first(page)).toBeGreaterThan(4150);
		await page.waitForTimeout(6000);
		expect(await first(page)).toBeGreaterThan(4150);
	});
	test("nor in what is looked for next", async ({ page }) => {
		test.slow();
		await opens(page, "=huge&file=slow");
		await field(page).fill("of the");
		await expect(count(page)).toContainText("1/70,377", { timeout: 15_000 });
		for (let i = 0; i < 10; i++) await field(page).press("Enter");
		await button(page, "Clear").click();
		await page.waitForTimeout(3000);
		const from = await first(page);
		await field(page).fill("validation");
		// Every fiftieth line has it, and the next one is where they are brought.
		const next = Math.ceil(from / 50);
		await expect(count(page)).toContainText("/48,000", { timeout: 15_000 });
		await page.waitForTimeout(9000);
		await expect(count(page)).toContainText(`${next}/48,000`);
	});
	test("Enter before the answer is meant, also on the number of a line", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await asks(page, "1,999");
		await field(page).press("Enter");
		await expect
			.poll(() => first(page), { timeout: 9000 })
			.toBeGreaterThan(1900);
		// Its line is here, and nothing is on its way any more.
		await page.waitForTimeout(2500);
		const there = await first(page);
		await button(page, "Clear").click();
		await page.waitForTimeout(600);
		expect(await first(page)).toBe(there);
	});
	test("where the file is another one, that is said and nothing else", async ({
		page,
	}) => {
		await opens(page, "=long");
		await inTest(page, { version: 2 });
		await text(page).click({ position: { x: 300, y: 27 } });
		await expect(said(page)).toContainText(["The file has changed"]);
		await page.waitForTimeout(800);
		expect(await said(page).count()).toBe(1);
	});
});

test.describe("the rest of a long line", () => {
	test("what was drawn upwards stays when the rest of the line where it began comes", async ({
		page,
	}) => {
		await opens(page, "=long&file=slow");
		await draws(page, 2, 0);
		const many = button(page, "Copy 3 lines");
		await expect(many).toBeVisible();
		await expect.poll(() => wholes(page)).toContain(3);
		await page.waitForTimeout(2500);
		await expect(many).toBeVisible();
		expect((await copies(page)).slice(1)).toEqual([
			TEXTS.long.line(1).length,
			SEQUENCE.lastIndexOf('"'),
		]);
	});
	test("and when the rest of the line where it ends comes", async ({
		page,
	}) => {
		await opens(page, "=long&file=slow");
		await draws(page, 3, 1);
		const many = button(page, "Copy 3 lines");
		await expect(many).toBeVisible();
		await page.waitForTimeout(3500);
		await expect(many).toBeVisible();
		expect((await copies(page))[1]).toBe(SEQUENCE.length);
	});
	test("a long word where it began has all its letters, also where another line was being read", async ({
		page,
	}) => {
		await opens(page, "=long&file=slow");
		await text(page).click({ position: { x: 300, y: ROW * 1.5 } });
		await draws(page, 2, 0);
		await page.waitForTimeout(4500);
		await page.keyboard.press("Shift+ArrowLeft");
		expect((await copies(page)).at(-1)).toBe(SEQUENCE.lastIndexOf('"'));
	});
	test("whoever presses the number of a line has the rest of that one, and not of the next", async ({
		page,
	}) => {
		await opens(page, "=long");
		// All of the first one is here.
		await numbers(page).nth(0).click();
		await page.waitForTimeout(1000);
		expect(await wholes(page)).toEqual([]);
		await numbers(page).nth(1).click();
		await page.waitForTimeout(1000);
		expect(await wholes(page)).toEqual([2]);
	});
	test("and is not told that the rest of the next one did not come", async ({
		page,
	}) => {
		await opens(page, "=long");
		await page.evaluate(() => {
			if (window.textDev) window.textDev.keeps = true;
		});
		await numbers(page).nth(0).click();
		await page.waitForTimeout(1000);
		expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
	});
});
