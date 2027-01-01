// The text viewer where two things happen at once: the file grows while somebody looks for something, or they go elsewhere before what
// they asked for is here. And the rows, letters and turns of the wheel that are easily one too few.
import { expect, type Page, test } from "@playwright/test";
import { TEXTS } from "../src/viewers/text/dev/made";
import { DEV } from "./components-page";

test.use({
	baseURL: DEV,
	viewport: { width: 820, height: 420 },
	permissions: ["clipboard-read", "clipboard-write"],
});
const text = (page: Page) => page.locator("[data-slot=text]");
const field = (page: Page) => page.getByRole("textbox");
const numbers = (page: Page) => text(page).locator("[data-slot=text-number]");
const hits = (page: Page) => text(page).locator("[data-slot=text-hit]");
const carets = (page: Page) => text(page).locator("[data-slot=text-caret]");
const spoken = (page: Page) => page.locator("[data-slot=announcer]");
const button = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name, exact: true });
const first = async (page: Page) =>
	Number(await numbers(page).first().textContent());
const inTest = (page: Page, change: object) =>
	page.evaluate((change) => {
		if (window.textDev) Object.assign(window.textDev, change);
	}, change);
const LOG = TEXTS.log;
const WARNS = Array.from({ length: LOG.count }, (_, at) => at).filter((at) =>
	LOG.line(at).includes("WARN"),
);
async function opens(page: Page, query = "") {
	await page.goto(`/?text${query}`);
	await expect(numbers(page).first()).toBeVisible({ timeout: 30_000 });
	await page.evaluate(() => document.fonts.ready);
}
/** It has grown, and is being read on: the first of two slow answers is still to come. */
const isReadOn = async (page: Page, added = 50) => {
	await inTest(page, { asked: [], added });
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect
		.poll(() => page.evaluate(() => window.textDev?.asked.length))
		.toBeGreaterThan(0);
};
const has = (page: Page, lines: string) =>
	expect(field(page)).toHaveAttribute("placeholder", `Find in ${lines} lines`, {
		timeout: 12_000,
	});

test.describe("while a file is read on", () => {
	test("what is looked for meanwhile is what is shown", async ({ page }) => {
		await opens(page, "&file=slow");
		await field(page).fill("epoch");
		await expect(field(page).locator("..")).toContainText("/4,198");
		await isReadOn(page);
		await field(page).fill("OutOfMemory");
		await has(page, "4,257");
		await page.waitForTimeout(2500);
		await expect(field(page).locator("..")).toContainText("1/1");
		await expect(hits(page)).toHaveCount(1);
		await isReadOn(page, 90);
		await field(page).fill("");
		await has(page, "4,297");
		await page.waitForTimeout(2500);
		await expect(hits(page)).toHaveCount(0);
	});
	test("nor does an answer about the word before come over the next one", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await field(page).fill("epoch");
		await expect(field(page).locator("..")).toContainText("/4,198");
		await inTest(page, { late: "epoch" });
		await isReadOn(page);
		await has(page, "4,257");
		// What has come is looked through for the old word now.
		const asks = () =>
			page.evaluate(() => window.textDev?.asked.map(({ find }) => find));
		await expect.poll(asks).toContain("epoch");
		await field(page).fill("OutOfMemory");
		await expect(field(page).locator("..")).toContainText("1/1");
		await page.waitForTimeout(2500);
		await expect(field(page).locator("..")).toContainText("1/1");
		await expect(hits(page)).toHaveCount(1);
	});
	test("whoever leaves the end is not brought back, and whoever comes to it stays", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await text(page).hover();
		await page.mouse.wheel(0, 99_999);
		await expect(numbers(page).last()).toHaveText("4207");
		await isReadOn(page);
		await page.mouse.wheel(0, -18 * 60);
		await expect.poll(() => first(page)).toBeLessThan(4150);
		const was = await first(page);
		await has(page, "4,257");
		expect(await first(page)).toBe(was);
		await isReadOn(page, 150);
		await page.mouse.wheel(0, 99_999);
		await expect(numbers(page).last()).toHaveText("4257");
		const end = await first(page);
		await has(page, "4,357");
		expect(await first(page)).toBe(end);
	});
	test("it is read once at a time", async ({ page }) => {
		test.slow();
		await opens(page, "&file=slow");
		await isReadOn(page);
		await has(page, "4,257");
		const looks = () =>
			page.evaluate(
				() => window.textDev?.asked.filter(({ version }) => !version).length,
			);
		expect(await looks()).toBe(1);
		// While it is being written there is a look every two seconds, but not where each of them takes one and more.
		await opens(page, "&file=live,slow");
		const lines = () => field(page).getAttribute("placeholder");
		const first = await lines();
		await expect.poll(lines, { timeout: 15_000 }).not.toBe(first);
		// That look asks once more, whether it was all.
		await page.waitForTimeout(500);
		const all = () => page.evaluate(() => window.textDev?.asked.length);
		const were = await all();
		await page.waitForTimeout(5000);
		expect(await all()).toBe(were);
	});
});

test.describe("whoever does something else before a line is here", () => {
	test("stays where they went", async ({ page }) => {
		await opens(page, "=huge&file=slow");
		await field(page).fill(":2000000");
		await expect.poll(() => first(page)).toBeGreaterThan(1_999_000);
		await text(page).hover();
		await page.mouse.wheel(0, -40_000);
		await expect.poll(() => first(page)).toBeLessThan(1_999_000);
		const was = await first(page);
		await page.waitForTimeout(3500);
		expect(await first(page)).toBe(was);
	});
	test("keeps what they selected", async ({ page }) => {
		await opens(page, "=long&file=slow");
		await field(page).fill("RNA-777");
		await expect(field(page).locator("..")).toContainText("1/1");
		const area = await text(page).boundingBox();
		if (!area) throw new Error("it is not there");
		const y = area.y + 9 + 18 * 3;
		await page.mouse.move(area.x + 60, y);
		await page.mouse.down();
		await page.mouse.move(area.x + 160, y, { steps: 3 });
		await page.mouse.up();
		await expect(button(page, /^Copy \d+ characters$/)).toBeVisible();
		await page.waitForTimeout(2500);
		await expect(button(page, /^Copy \d+ characters$/)).toBeVisible();
	});
});

test.describe("only the lines that have it", () => {
	const opensOnly = async (page: Page) => {
		await opens(page);
		await field(page).fill("warn");
		await button(page, "Only matching lines").click();
		await expect(numbers(page).nth(1)).toHaveText(`${WARNS[1] + 1}`);
		await page.waitForTimeout(300);
	};
	test("a selection of them is not one of other lines", async ({ page }) => {
		await opensOnly(page);
		await text(page).focus();
		await page.keyboard.press("ControlOrMeta+a");
		await expect(button(page, `Copy ${WARNS.length} lines`)).toBeVisible();
		await field(page).fill("nowhere");
		await expect(spoken(page)).toContainText("No line has nowhere");
		await expect(button(page, /^Copy \d+ lines$/)).toHaveCount(0);
	});
	test("a number that the file does not have is none of them", async ({
		page,
	}) => {
		await opensOnly(page);
		await field(page).fill("1,999");
		await expect(spoken(page)).toContainText("Line 1,999: ");
		await expect(spoken(page)).not.toContainText("of 0 lines");
	});
	test("a long one is named by its number in the file", async ({ page }) => {
		await opens(page, "=long");
		await field(page).fill('"everything');
		await button(page, "Only matching lines").click();
		await button(page, "Wrap long lines").click();
		await expect(numbers(page)).toHaveText(["5"]);
		await text(page).hover();
		await page.mouse.wheel(0, 99_999);
		await expect(button(page, /^Show all/)).toHaveAccessibleName(
			"Show all of line 5",
		);
	});
	test("whoever goes back to all of them is at the same one where lines are wrapped", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 430, height: 420 });
		await opens(page);
		const goesOn = async (from: number, to: number) => {
			for (let nth = from; nth <= to; nth++) {
				await field(page).press("Enter");
				await expect(field(page).locator("..")).toContainText(
					`${nth}/${WARNS.length}`,
				);
			}
		};
		await field(page).fill("warn");
		await expect(field(page).locator("..")).toContainText("1/");
		await goesOn(2, 5);
		await button(page, "Only matching lines").click();
		await expect(numbers(page).nth(1)).toHaveText(`${WARNS[1] + 1}`);
		await goesOn(6, 7);
		await field(page).press("Escape");
		await expect(button(page, "Only matching lines")).toHaveCount(0);
		await expect(
			numbers(page).filter({ hasText: new RegExp(`^${WARNS[6] + 1}$`) }),
		).toBeVisible();
	});
});

test("a number in the field is not looked for where the file has changed", async ({
	page,
}) => {
	await opens(page);
	await field(page).fill(":1");
	await inTest(page, { version: 2 });
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(page.locator("[data-sonner-toast]")).toContainText(
		"The file has changed",
	);
	await page.waitForTimeout(400);
	await expect(hits(page)).toHaveCount(0);
	await expect(button(page, "Only matching lines")).toHaveCount(0);
});

test("after a search that failed the one before is there again", async ({
	page,
}) => {
	await opens(page);
	const why = page.getByRole("main").getByText("The file is missing");
	await field(page).fill("epoch");
	await expect(field(page).locator("..")).toContainText("1/4,198");
	await inTest(page, { fails: true });
	await field(page).fill("OutOfMemory");
	await expect(why).toBeVisible();
	await inTest(page, { fails: false });
	await field(page).fill("epoch");
	await expect(why).toHaveCount(0);
	await expect(field(page).locator("..")).toContainText("1/4,198");
});

test("the rest of a line can be asked for again where it did not come", async ({
	page,
}) => {
	await opens(page, "=long");
	await button(page, "Wrap long lines").click();
	await text(page).hover();
	await page.mouse.wheel(0, 300);
	const more = button(page, "Show all of line 2");
	await inTest(page, { fails: true });
	await more.click();
	await page.waitForTimeout(300);
	await inTest(page, { fails: false });
	await more.click();
	await expect(more).toHaveCount(0);
});

test("a place is drawn once in a line of many rows", async ({ page }) => {
	await page.setViewportSize({ width: 620, height: 300 });
	await opens(page, "=report");
	await text(page).focus();
	for (const key of ["ArrowDown", "ArrowDown", "End"])
		await page.keyboard.press(key);
	await expect(carets(page)).toHaveCount(1);
	expect((await carets(page).boundingBox())?.x).toBeGreaterThan(400);
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	await expect(carets(page)).toHaveCount(1);
	expect((await carets(page).boundingBox())?.x).toBeLessThan(200);
});

test("what is selected stays where the keys go to the field and come back", async ({
	page,
}) => {
	await opens(page);
	await text(page).focus();
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.press("ControlOrMeta+f");
	await page.keyboard.press("Escape");
	await expect(text(page)).toBeFocused();
	await expect(button(page, "Copy 4,207 lines")).toBeVisible();
});

test("a picture of several signs is taken whole and told whole, and what is not seen by its code", async ({
	page,
}) => {
	await opens(page, "=letters");
	const [pictures, hidden] = [TEXTS.letters.line(3), TEXTS.letters.line(8)];
	const at = pictures.indexOf("\u26a0");
	const place = await text(page).evaluate((area, at) => {
		const row = area.querySelectorAll("[data-slot=text-row]")[3];
		const letters = row.querySelector("span.whitespace-pre")?.firstChild;
		if (!letters) return [0, 0] as const;
		const range = document.createRange();
		range.setStart(letters, at);
		range.setEnd(letters, at + 2);
		const { x, y, width, height } = range.getBoundingClientRect();
		return [x + width / 2 - 2, y + height / 2] as const;
	}, at);
	await page.mouse.dblclick(...place);
	await page.keyboard.press("ControlOrMeta+c");
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe("\u26a0\ufe0f");
	await page.keyboard.press("End");
	for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowLeft");
	await expect(spoken(page)).toHaveText(/👩🏽‍🔬$/);
	for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Home");
	for (let i = 0; i < hidden.indexOf("\u202e"); i++)
		await page.keyboard.press("ArrowRight");
	await expect(spoken(page)).toHaveText(/U\+202E$/);
});

test("a turn of the wheel does not look through a long line for each row that it is drawn in", async ({
	page,
}) => {
	await opens(page, "=long");
	await button(page, "Wrap long lines").click();
	await field(page).fill(":5");
	await expect(numbers(page).filter({ hasText: /^5$/ })).toBeVisible();
	await text(page).hover();
	await page.mouse.wheel(0, 450);
	await expect(button(page, /^Show all of line/)).toHaveCount(0);
	await field(page).fill("789");
	await expect.poll(() => hits(page).count()).toBeGreaterThan(50);
	const bar = page.locator("[data-slot=bar-thumb]").first();
	const before = await bar.boundingBox();
	// How long it takes depends on the machine, and how often all of the line is gone through does not.
	const often = await text(page).evaluate(async (area) => {
		const whole = String.prototype.toLowerCase;
		let often = 0;
		Object.defineProperty(String.prototype, "toLowerCase", {
			configurable: true,
			writable: true,
			value(this: string) {
				if (this.length > 100_000) often++;
				return whole.call(this);
			},
		});
		for (let i = 0; i < 20; i++) {
			area.dispatchEvent(
				new WheelEvent("wheel", {
					deltaY: 36,
					bubbles: true,
					cancelable: true,
				}),
			);
			await new Promise((done) => requestAnimationFrame(done));
		}
		return often;
	});
	expect(await bar.boundingBox()).not.toEqual(before);
	// Once for a turn or so, and not once for each of the rows that it is drawn in.
	expect(often).toBeLessThan(60);
});

test("what was found at the end stays where it is while the file grows", async ({
	page,
}) => {
	await opens(page);
	await field(page).fill("OutOfMemory");
	await expect(spoken(page)).toContainText("Line 4,207: ");
	await expect(numbers(page).last()).toHaveText("4207");
	const was = await first(page);
	await isReadOn(page, 9);
	await has(page, "4,216");
	expect(await first(page)).toBe(was);
});

test("no turn of the wheel is lost, however fast they come", async ({
	page,
}) => {
	await opens(page);
	await text(page).evaluate((area) => {
		for (let i = 0; i < 10; i++)
			area.dispatchEvent(
				new WheelEvent("wheel", {
					deltaY: 18,
					bubbles: true,
					cancelable: true,
				}),
			);
	});
	await expect.poll(() => first(page)).toBe(11);
});

test("the place behind a line is where its last letter ends, whatever its letters are", async ({
	page,
}) => {
	await opens(page, "=letters");
	await text(page).focus();
	for (let line = 1; line <= 14; line++) {
		if (line > 1) await page.keyboard.press("ArrowDown");
		await page.keyboard.press("End");
		const [caret, end] = await text(page).evaluate((area) => {
			const at = area.querySelector("[data-slot=text-caret]");
			const all = at?.parentElement?.querySelectorAll("span.whitespace-pre");
			const last = all?.[all.length - 1]?.getBoundingClientRect().right;
			return [(at?.getBoundingClientRect().left ?? 0) + 1, last];
		});
		if (end !== undefined)
			expect(Math.abs(caret - end), `line ${line}`).toBeLessThan(2.1);
	}
});

test.describe("what did not come", () => {
	const why = (page: Page) =>
		page.getByRole("main").getByText("The file is missing or cannot be read.");
	test("lines are said to be missing, and are asked for again", async ({
		page,
	}) => {
		await opens(page, "=huge");
		await inTest(page, { fails: true });
		await field(page).fill(":1000000");
		await expect(why(page)).toBeVisible();
		await expect(spoken(page)).toContainText("cannot be read");
		await inTest(page, { fails: false });
		await button(page, "Read it again").click();
		await expect(why(page)).toHaveCount(0);
		await expect(numbers(page).filter({ hasText: /^1000000$/ })).toBeVisible();
		await expect(text(page).locator("[data-slot=text-awaited]")).toHaveCount(0);
	});
	test("the marks of the word before go with it, and all lines are there again", async ({
		page,
	}) => {
		await opens(page);
		await field(page).fill("warn");
		await button(page, "Only matching lines").click();
		await expect(numbers(page).nth(1)).toHaveText(`${WARNS[1] + 1}`);
		await inTest(page, { fails: true });
		await field(page).fill("validation");
		await expect(why(page)).toBeVisible();
		await expect(hits(page)).toHaveCount(0);
		const from = await first(page);
		await expect(numbers(page).nth(1)).toHaveText(`${from + 1}`);
		await inTest(page, { fails: false });
		await button(page, "Read it again").click();
		await expect(why(page)).toHaveCount(0);
		await expect(hits(page).first()).toBeVisible();
		await expect(field(page).locator("..")).toContainText("1/83");
	});
	test("the rest of a line says why", async ({ page }) => {
		await opens(page, "=long");
		await button(page, "Wrap long lines").click();
		await text(page).hover();
		await page.mouse.wheel(0, 300);
		await inTest(page, { fails: true });
		await button(page, "Show all of line 2").click();
		await expect(page.locator("[data-sonner-toast]")).toContainText(
			"The file is missing or cannot be read.",
		);
	});
});

test("where a line is longer than it is given, the steps go on behind what is not shown", async ({
	page,
}) => {
	await opens(page, "=long");
	await inTest(page, { most: 210_000 });
	await field(page).fill("probe-7");
	const count = field(page).locator("..");
	await expect(count).toContainText("1/2");
	await field(page).press("Enter");
	await expect(page.locator("[data-sonner-toast]")).toContainText(
		"It stands behind character 200,000 of this line",
	);
	await field(page).press("Enter");
	await expect(count).toContainText("1/2");
	await expect(text(page).locator("[data-on]")).toBeVisible();
});

test("whoever goes back to all lines before the found ones are here is at theirs", async ({
	page,
}) => {
	await opens(page, "=huge&file=slow");
	await field(page).fill("warn");
	const isOnly = button(page, "Only matching lines");
	await expect(isOnly).toBeVisible({ timeout: 15_000 });
	await isOnly.click();
	await expect(numbers(page).nth(1)).toBeVisible();
	await text(page).hover();
	// Further down than the places that came with the answer.
	await page.mouse.wheel(0, 18 * 20_000);
	await expect(text(page).locator("[data-slot=text-awaited]")).not.toHaveCount(
		0,
	);
	await isOnly.click();
	await expect(isOnly).toHaveAttribute("aria-pressed", "false", {
		timeout: 10_000,
	});
	// About one line in a hundred has it.
	await expect.poll(() => first(page)).toBeGreaterThan(1_800_000);
});

test("a step that is pressed before its line is here goes to the next place in that line", async ({
	page,
}) => {
	await opens(page, "=huge&file=slow");
	// Each warning has it three times, and no other line has it.
	await field(page).fill("of the");
	const at = (nth: number) =>
		expect(field(page).locator("..")).toContainText(`${nth}/70,377`);
	await at(1);
	const isOnly = button(page, "Only matching lines");
	await isOnly.click();
	await expect(hits(page).nth(4)).toBeVisible();
	for (let i = 0; i < 39; i++) await field(page).press("Enter");
	await at(40);
	// More than a thousand lines further on in the file none of them is here.
	await isOnly.click();
	await expect(isOnly).toHaveAttribute("aria-pressed", "false");
	await field(page).press("Enter");
	await at(41);
});

test("what is found in a row that goes on is marked where it stands", async ({
	page,
}) => {
	// The line before its end begins two letters further in, and so does what goes on of it.
	const word = "_wrapped_call_impl";
	await opens(page);
	await field(page).fill(word);
	await expect(hits(page).first()).toBeVisible();
	const apart = await text(page).evaluate((area, word) => {
		const hit = area.querySelector("[data-slot=text-hit]");
		const row = hit?.closest("[data-slot=text-row]");
		if (!hit || !row) return undefined;
		const walks = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
		while (walks.nextNode()) {
			const node = walks.currentNode as Text;
			const from = node.data.indexOf(word);
			if (from < 0) continue;
			const range = document.createRange();
			range.setStart(node, from);
			range.setEnd(node, from + word.length);
			const [its, mark] = [range, hit].map((of) => of.getBoundingClientRect());
			return [mark.left - its.left, mark.right - its.right].map(Math.abs);
		}
		return undefined;
	}, word);
	expect(apart).toBeDefined();
	expect(Math.max(...(apart ?? [99]))).toBeLessThan(2);
});

test.describe("in a pane that gets wider or narrower", () => {
	test("the same words are at the head of the view in a long line", async ({
		page,
	}) => {
		await opens(page, "=long");
		await button(page, "Wrap long lines").click();
		await text(page).hover();
		await page.mouse.wheel(0, 300);
		await button(page, "Show all of line 2").click();
		await expect(button(page, "Show all of line 2")).toHaveCount(0);
		await page.mouse.wheel(0, 18 * 120);
		const head = async () =>
			Number(
				/RNA-(\d+)/.exec(
					(await text(page)
						.locator("[data-slot=text-row]")
						.allTextContents()
						.then((rows) => rows.slice(0, 2).join(""))) ?? "",
				)?.[1],
			);
		await expect.poll(head).toBeGreaterThan(200);
		const was = await head();
		const widths = [700, 560, 500, 640, 900, 610, 820];
		for (const width of [...widths, ...widths, ...widths]) {
			await page.setViewportSize({ width, height: 420 });
			await expect
				.poll(async () => Math.abs((await head()) - was))
				.toBeLessThan(5);
			// At the width where it began nothing has moved, however often that was.
			if (width === 820) await expect.poll(head).toBe(was);
		}
	});
});

test.describe("the bar", () => {
	test("leads into a line that takes many rows", async ({ page }) => {
		await opens(page, "=long");
		await button(page, "Wrap long lines").click();
		const box = await text(page).boundingBox();
		if (!box) throw new Error("it is not there");
		const row = () => text(page).locator("[data-slot=text-row]").first();
		await page.mouse.click(box.x + box.width - 5, box.y + box.height * 0.42);
		await expect(row()).not.toContainText("records");
		await expect(row()).toContainText("RNA-");
	});
	test("has marks too where more lines have it than are named", async ({
		page,
	}) => {
		await opens(page, "=huge");
		await field(page).fill("epoch 1");
		const marks = page.locator("[data-slot=text-found]");
		await expect(marks).not.toHaveCount(0);
		const highest = await marks.evaluateAll((all) =>
			Math.max(...all.map((mark) => mark.getBoundingClientRect().height)),
		);
		// A fifth of the epochs begin so.
		const box = await text(page).boundingBox();
		expect(highest / (box?.height ?? 1)).toBeGreaterThan(0.18);
		expect(highest / (box?.height ?? 1)).toBeLessThan(0.25);
	});
});

test("the button for a copy says what it would take now", async ({ page }) => {
	await opens(page);
	await text(page).focus();
	await page.keyboard.press("Shift+ArrowRight");
	await button(page, "Copy 1 character").click();
	await expect(button(page, "Copied")).toBeVisible();
	await page.keyboard.press("Shift+ArrowRight");
	// At once, and not only when "Copied" has stood there long enough.
	await expect(button(page, "Copy 2 characters")).toBeVisible({
		timeout: 700,
	});
	// All of a file that is too large is refused at once, selected or not.
	await opens(page, "=huge");
	const all = button(page, /^All 2,400,000 lines: that is more/);
	await expect(all).toHaveAttribute("aria-disabled", "true");
	await text(page).focus();
	await page.keyboard.press("ControlOrMeta+a");
	await expect(all).toHaveAttribute("aria-disabled", "true");
	await numbers(page).first().click();
	await expect(button(page, "Copy 1 line")).toBeEnabled();
	// And where a number goes beyond the last line it says how many there are.
	const count = field(page).locator("..");
	await field(page).fill(":2400001");
	await expect(count).toContainText("2,400,000 lines");
	await field(page).fill(":2400000");
	await expect(count).not.toContainText("lines");
});

test("the end of a line that goes on is not taken with what is shown of it", async ({
	page,
}) => {
	await opens(page, "=long");
	await button(page, "Wrap long lines").click();
	await text(page).hover();
	await page.mouse.wheel(0, 300);
	// The rest comes by itself to where somebody is, and here it does not.
	await inTest(page, { fails: true });
	await numbers(page).filter({ hasText: /^2$/ }).click();
	const more = button(page, "Show all of line 2");
	const row = text(page).locator("[data-slot=text-row]").filter({ has: more });
	const taken = await row.locator("[data-slot=text-taken]").boundingBox();
	const last = await row.locator("span.whitespace-pre").last().boundingBox();
	if (!taken || !last) throw new Error("nothing is taken");
	expect(taken.x + taken.width - last.x - last.width).toBeLessThan(2.1);
});

test("keys that make a letter step nowhere", async ({ page }) => {
	await opens(page);
	await field(page).fill("warn");
	const count = field(page).locator("..");
	await expect(count).toContainText(`1/${WARNS.length}`);
	await field(page).evaluate((field) => {
		field.dispatchEvent(
			new KeyboardEvent("keydown", {
				key: "Enter",
				bubbles: true,
				isComposing: true,
			}),
		);
	});
	await page.waitForTimeout(300);
	await expect(count).toContainText(`1/${WARNS.length}`);
	await field(page).press("Enter");
	await expect(count).toContainText(`2/${WARNS.length}`);
	// And with Tab the keys come to the text.
	await field(page).press("Tab");
	for (let i = 0; i < 4; i++) {
		if (await text(page).evaluate((area) => area === document.activeElement))
			break;
		await page.keyboard.press("Tab");
	}
	await expect(text(page)).toBeFocused();
});

test.describe("another file", () => {
	test("has nothing selected, and all its lines are shown", async ({
		page,
	}) => {
		await opens(page);
		await field(page).fill("warn");
		const isOnly = button(page, "Only matching lines");
		await isOnly.click();
		const second = numbers(page).nth(1);
		await expect(second).toHaveText(`${WARNS[1] + 1}`);
		await second.click();
		await expect(button(page, "Copy 1 line")).toBeVisible();
		await inTest(page, { version: 2 });
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await expect(page.locator("[data-sonner-toast]")).toContainText(
			"The file has changed",
		);
		await expect(isOnly).toHaveAttribute("aria-pressed", "false");
		await expect(button(page, "Copy all 4,207 lines")).toBeVisible();
		// It is looked through again from there, and nobody is told that it failed.
		await expect(hits(page).first()).toBeVisible();
		await expect(button(page, "Read it again")).toHaveCount(0);
	});
	test("is looked through for what was typed when it came", async ({
		page,
	}) => {
		await opens(page, "=huge");
		await field(page).fill(":2000000");
		await expect.poll(() => first(page)).toBeGreaterThan(1_999_000);
		await inTest(page, { version: 2 });
		await field(page).fill("warn");
		await expect(page.locator("[data-sonner-toast]")).toContainText(
			"The file has changed",
		);
		await expect(hits(page).first()).toBeVisible();
		await expect(button(page, "Read it again")).toHaveCount(0);
		await expect(spoken(page)).not.toContainText("changed meanwhile");
		const near = await page.evaluate(
			() => window.textDev?.asked.filter(({ find }) => find).at(-1)?.near,
		);
		expect(near).toBeGreaterThan(1_999_000);
	});
	test("one that is read in another way by now is only shown anew", async ({
		page,
	}) => {
		await opens(page);
		await text(page).hover();
		await page.mouse.wheel(0, 18 * 50);
		const was = await first(page);
		await inTest(page, {
			added: 3,
			readAs: "cp1252 lf",
			notes: ["It is read as Windows-1252."],
		});
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await has(page, "4,210");
		await expect(
			page.getByRole("main").getByText("It is read as Windows-1252."),
		).toBeVisible();
		expect(await first(page)).toBe(was);
		await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
	});
});

test("what there is to know of a file that grows can come later", async ({
	page,
}) => {
	await opens(page, "=short&file=gone");
	const known = page.getByRole("main").getByText(/^The version you opened/);
	await expect(known).toBeVisible();
	await inTest(page, { added: 2, notes: ["Colour codes are left out."] });
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await expect(numbers(page)).toHaveText(["1", "2", "3"]);
	await expect(known).toHaveText(
		"The version you opened is gone: this is the file as it is now. Colour codes are left out.",
	);
	// All of it is in sight, and there is no way to its end.
	await expect(button(page, "To the end")).toHaveCount(0);
});

test("of the found lines alone each is told by its number in the file", async ({
	page,
}) => {
	await opens(page);
	await field(page).fill("warn");
	await button(page, "Only matching lines").click();
	await expect(numbers(page).nth(1)).toHaveText(`${WARNS[1] + 1}`);
	await field(page).press("Enter");
	await expect(spoken(page)).toContainText(
		`2 of ${WARNS.length}, Line ${(WARNS[1] + 1).toLocaleString("en-US")}: `,
	);
});
