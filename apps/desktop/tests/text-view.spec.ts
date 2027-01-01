// The text viewer on its development page (docs/design/design-system.md, section 6, "Viewers").
import { expect, type Page, test } from "@playwright/test";
import { TEXTS } from "../src/viewers/text/dev/made";
import { DEV } from "./components-page";

test.use({
	baseURL: DEV,
	viewport: { width: 820, height: 420 },
	permissions: ["clipboard-read", "clipboard-write"],
});

const ROW = 18;
const text = (page: Page) => page.locator("[data-slot=text]");
const field = (page: Page) => page.getByRole("textbox");
const rows = (page: Page) => text(page).locator("[data-slot=text-row]");
const numbers = (page: Page) => text(page).locator("[data-slot=text-number]");
const hits = (page: Page) => text(page).locator("[data-slot=text-hit]");
const taken = (page: Page) => text(page).locator("[data-slot=text-taken]");
const caret = (page: Page) => text(page).locator("[data-slot=text-caret]");
const spoken = (page: Page) => page.locator("[data-slot=announcer]");
const toast = (page: Page) => page.locator("[data-sonner-toast]");
const button = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name, exact: true });
const pasted = (page: Page) =>
	page.evaluate(() => navigator.clipboard.readText());
const keys = async (page: Page, ...all: string[]) => {
	for (const key of all) await page.keyboard.press(key);
};
/** The first line that is in sight and the last one, by their numbers. */
const sight = async (page: Page) => {
	const all = await numbers(page).allTextContents();
	return [Number(all[0]), Number(all.at(-1))];
};
const begins = (page: Page, line: number) =>
	expect.poll(async () => (await sight(page))[0]).toBe(line);
const isInSight = (page: Page, line: number) =>
	expect(
		numbers(page)
			.filter({ hasText: `${line}` })
			.first(),
	).toBeVisible();
const inTest = (page: Page, change: object) =>
	page.evaluate((change) => {
		if (window.textDev) Object.assign(window.textDev, change);
	}, change);
const LOG = TEXTS.log;
const SCRIPT = TEXTS.script;
/** A line of the log that takes two rows: a warning. */
const WARNS = Array.from({ length: LOG.count }, (_, at) => at).filter((at) =>
	LOG.line(at).includes("WARN"),
);

async function opens(page: Page, query = "") {
	await page.goto(`/?text${query}`);
	await expect(text(page)).toBeVisible({ timeout: 30_000 });
	// Until the letters are there they can have another width.
	await page.evaluate(() => document.fonts.ready);
}
/** Before the so many-th letter of a line, where that is drawn. */
async function before(page: Page, line: number, at: number) {
	const place = await text(page).evaluate(
		(area, [line, at]) => {
			const rows = [...area.querySelectorAll("[data-slot=text-row]")];
			const isNumbered = (row: Element) =>
				row.querySelector("[data-slot=text-number]")?.textContent;
			const first = rows.findIndex((row) => isNumbered(row) === `${line}`);
			let left = at;
			for (let i = first; i >= 0 && rows[i]; i++) {
				if (i > first && isNumbered(rows[i])) break;
				const box = rows[i].getBoundingClientRect();
				for (const span of rows[i].querySelectorAll("span.whitespace-pre")) {
					const node = span.firstChild as Text;
					if (left <= node.data.length) {
						const range = document.createRange();
						range.setStart(node, left);
						range.collapse(true);
						const { x } = range.getBoundingClientRect();
						return [x, box.y + box.height / 2];
					}
					left -= node.data.length;
				}
				if (rows[i].querySelector("span.whitespace-pre") === null)
					return [area.getBoundingClientRect().x + 60, box.y + box.height / 2];
			}
			return undefined;
		},
		[line, at] as const,
	);
	if (!place) throw new Error(`line ${line} is not in sight`);
	return place as [number, number];
}
const copies = async (page: Page) => {
	await page.evaluate(() => navigator.clipboard.writeText("nothing yet"));
	await keys(page, "ControlOrMeta+c");
	await expect.poll(() => pasted(page)).not.toBe("nothing yet");
	return pasted(page);
};
const finds = async (page: Page, find: string, count: string) => {
	await field(page).fill(find);
	await expect(field(page).locator("..")).toContainText(count);
};

test.describe("a file", () => {
	test("has its numbers, and every letter stands where it is reckoned to be", async ({
		page,
	}) => {
		for (const name of ["letters", "code", "script"]) {
			await opens(page, `=${name}`);
			await expect(numbers(page).first()).toHaveText("1");
			const gaps = await rows(page).evaluateAll((rows) =>
				rows.flatMap((row) => {
					const all = [...row.querySelectorAll("span.whitespace-pre")].map(
						(one) => ({
							text: one.textContent,
							isSign: one.hasAttribute("title"),
							box: one.getBoundingClientRect(),
						}),
					);
					// Behind a tab there is room, and a sign has some round it.
					return all.slice(1).flatMap((one, i) => {
						const gap = one.box.left - all[i].box.right;
						// The room that a tab leaves is a letter wide or more.
						return gap < 5 ? [{ gap, by: all[i].text }] : [];
					});
				}),
			);
			for (const { gap, by } of gaps)
				expect(Math.abs(gap), `${name}: after ${by}`).toBeLessThan(2.1);
		}
	});

	test("of words is wrapped, one of code is not, and a button changes that where a line is too long", async ({
		page,
	}) => {
		const wrap = button(page, "Wrap long lines");
		await opens(page);
		await expect(wrap).toHaveAttribute("aria-pressed", "true");
		const line = WARNS[0] + 1;
		await isInSight(page, line);
		const box = async (line: number) =>
			(await numbers(page)
				.filter({ hasText: new RegExp(`^${line}$`) })
				.boundingBox()) ?? { y: 0 };
		const high = async () => (await box(line + 1)).y - (await box(line)).y;
		expect(await high()).toBeGreaterThan(ROW);
		expect((await high()) % ROW).toBe(0);
		await wrap.click();
		await expect(wrap).toHaveAttribute("aria-pressed", "false");
		expect(await high()).toBe(ROW);
		await opens(page, "=script");
		await expect(wrap).toHaveAttribute("aria-pressed", "false");
		await page.setViewportSize({ width: 1400, height: 420 });
		await expect(wrap).toHaveCount(0);
		await opens(page, "=short");
		await expect(rows(page)).toHaveCount(1);
		await expect(wrap).toHaveCount(0);
		await opens(page, "=empty");
		await expect(page.getByText("The file is empty")).toBeVisible();
		await expect(field(page)).toHaveCount(0);
		await expect(button(page, /^Copy/)).toHaveCount(0);
	});

	test("what goes on in another row stands under where the line begins, and keeps its number in sight", async ({
		page,
	}) => {
		await opens(page, "=long");
		await button(page, "Wrap long lines").click();
		const first = await rows(page)
			.nth(1)
			.locator("span.whitespace-pre")
			.first()
			.boundingBox();
		const second = await rows(page)
			.nth(2)
			.locator("span.whitespace-pre")
			.first()
			.boundingBox();
		const cell =
			(first?.width ?? 0) /
			((await rows(page).nth(1).textContent())?.length ?? 1);
		// Two blanks are what the line begins with.
		expect((second?.x ?? 0) - (first?.x ?? 0)).toBeCloseTo(2 * cell, 0);
		await expect(numbers(page)).toHaveText(["1", "2"]);
		await text(page).hover();
		await page.mouse.wheel(0, 200);
		await expect(numbers(page).first()).toHaveText("2");
		const head = await numbers(page).first().boundingBox();
		const area = await text(page).boundingBox();
		expect((head?.y ?? 0) - (area?.y ?? 0)).toBeGreaterThanOrEqual(0);
		expect((head?.y ?? 0) - (area?.y ?? 0)).toBeLessThan(ROW);
	});

	test("a line that is too long to be given at once is shown as far as it goes, and then whole", async ({
		page,
	}) => {
		await opens(page, "=long");
		await button(page, "Wrap long lines").click();
		await text(page).hover();
		await page.mouse.wheel(0, 300);
		const more = button(page, /^Show all of line/);
		await expect(more).toHaveAccessibleName("Show all of line 2");
		await more.click();
		await expect(more).toHaveCount(0);
		await expect(rows(page).last()).toContainText("RNA-");
		// And one that no screen would show is told to be that.
		await keys(page, "ControlOrMeta+f");
		await page.keyboard.type("everything");
		await isInSight(page, 5);
		await text(page).hover();
		await page.mouse.wheel(0, 450);
		await expect(more).toHaveAccessibleName("Show all of line 5");
		await more.click();
		await expect(rows(page).last()).toContainText("0123456789");
		await expect(toast(page)).toHaveCount(0);
		await keys(page, "ControlOrMeta+End");
		await more.click();
		await expect(toast(page)).toContainText(
			"Only the first 200,000 letters of a line are shown.",
		);
	});
});

test.describe("moving in it", () => {
	test("the wheel goes line by line, and to the last one and no further", async ({
		page,
	}) => {
		await opens(page);
		await text(page).hover();
		await page.mouse.wheel(0, ROW * 5);
		await begins(page, 6);
		await page.mouse.wheel(0, ROW * 3000);
		await expect
			.poll(() => sight(page).then(([first]) => first))
			.toBeGreaterThan(2500);
		await expect(rows(page).first()).not.toHaveText(/^\d+$/);
		await keys(page, "Tab", "Tab", "Tab", "Tab");
		await text(page).focus();
		await keys(page, "ControlOrMeta+ArrowDown");
		if (process.platform !== "darwin") await keys(page, "Control+End");
		await expect(numbers(page).last()).toHaveText(`${LOG.count}`);
		await expect(rows(page).last()).toContainText("by PyTorch");
		const last = await rows(page).last().boundingBox();
		const area = await text(page).boundingBox();
		const under = (area?.y ?? 0) + (area?.height ?? 0) - (last?.y ?? 0) - ROW;
		expect(under).toBe(8);
		await text(page).hover();
		await page.mouse.wheel(0, 500);
		await page.waitForTimeout(100);
		expect((await rows(page).last().boundingBox())?.y).toBe(last?.y);
		// Its last line takes two rows.
		await page.mouse.wheel(0, -ROW * 4);
		await expect
			.poll(async () => (await numbers(page).last().textContent()) ?? "")
			.not.toBe("4207");
	});

	test("the bar leads to any place of millions of lines, and its ends are theirs", async ({
		page,
	}) => {
		await opens(page, "=huge");
		const thumb = page.locator("[data-slot=bar-along] [data-slot=bar-thumb]");
		const bar = await page.locator("[data-slot=bar-along]").boundingBox();
		if (!bar) throw new Error("there is no bar");
		const drags = async (to: number) => {
			const at = await thumb.boundingBox();
			if (!at) throw new Error("there is no thumb");
			await page.mouse.move(at.x + 3, at.y + at.height / 2);
			await page.mouse.down();
			await page.mouse.move(at.x + 3, to, { steps: 5 });
			await page.mouse.up();
		};
		await drags(bar.y + bar.height / 2);
		await expect
			.poll(async () => Math.abs((await sight(page))[0] - 1_200_000))
			.toBeLessThan(20_000);
		await expect(rows(page).first()).toContainText("loss");
		await drags(bar.y + bar.height + 90);
		await expect(numbers(page).last()).toHaveText("2400000");
		await drags(bar.y - 90);
		await expect(numbers(page).first()).toHaveText("1");
		// Nothing of what was passed by was asked for in all its length.
		const asked = await page.evaluate(() => window.textDev?.asked.length ?? 0);
		expect(asked).toBeLessThan(40);
	});

	test("a long line is moved to the side, and its number stays", async ({
		page,
	}) => {
		await opens(page, "=long");
		await expect(rows(page).nth(1)).toContainText('"records"');
		await text(page).hover();
		await page.mouse.wheel(700, 0);
		await expect(rows(page).nth(1)).not.toContainText('"records"');
		await expect(numbers(page)).toHaveText(["1", "2", "3", "4", "5", "6"]);
		// Of thousands of letters only those in sight are drawn.
		const long = (await rows(page).nth(1).textContent()) ?? "";
		expect(long.length).toBeLessThan(160);
		await text(page).focus();
		await keys(page, "ArrowDown", "End");
		await expect(caret(page)).toBeVisible();
		await keys(page, "Home");
		await expect(rows(page).nth(1)).toContainText('"records"');
	});

	test("with the keys: by letters, words, rows and pages, and from what is in sight", async ({
		page,
	}) => {
		await opens(page, "=script");
		const mac = process.platform === "darwin";
		const word = mac ? "Alt" : "Control";
		const at = async () => {
			const box = await caret(page).boundingBox();
			const begin = await before(page, 1, 0);
			const wide = (await before(page, 1, 10))[0] - begin[0];
			return [
				Math.round(((box?.x ?? 0) + 1 - begin[0]) / (wide / 10)),
				Math.round(((box?.y ?? 0) - begin[1] + ROW / 2) / ROW) + 1,
			];
		};
		await keys(page, "Tab", "Tab", "Tab");
		await text(page).focus();
		await keys(page, "ArrowRight", "ArrowRight");
		expect(await at()).toEqual([2, 1]);
		await keys(page, `${word}+ArrowRight`);
		// Over the quotation marks to the end of "Align".
		expect(await at()).toEqual([8, 1]);
		await keys(page, "End");
		expect(await at()).toEqual([SCRIPT.line(0).length, 1]);
		// Over a shorter line, and back to as far to the right as before.
		await keys(page, "ArrowDown");
		expect(await at()).toEqual([10, 2]);
		await keys(page, "ArrowUp");
		expect(await at()).toEqual([SCRIPT.line(0).length, 1]);
		await keys(page, "ArrowRight");
		expect(await at()).toEqual([0, 2]);
		await keys(page, "ArrowLeft");
		expect(await at()).toEqual([SCRIPT.line(0).length, 1]);
		await keys(page, "Home", "PageDown");
		await expect(spoken(page)).toContainText(/Line 1\d: /);
		const [first] = await sight(page);
		expect(first).toBeGreaterThan(10);
		await keys(page, "Shift+Space");
		await begins(page, 1);
		// Whoever has looked elsewhere goes on from there.
		await text(page).hover();
		await page.mouse.wheel(0, ROW * 20);
		await begins(page, 21);
		await keys(page, "ArrowDown");
		await expect(caret(page)).toBeVisible();
		await begins(page, 21);
		await keys(page, mac ? "Meta+ArrowDown" : "Control+End");
		await expect(numbers(page).last()).toHaveText(`${SCRIPT.count}`);
		await keys(page, mac ? "Meta+ArrowUp" : "Control+Home");
		await begins(page, 1);
		// And out of it: no key is caught.
		await keys(page, "Shift+Tab");
		await expect(text(page)).not.toBeFocused();
	});
});

test.describe("taking from it", () => {
	const line = (n: number) => SCRIPT.line(n - 1);
	test("a drag takes letters over several lines, and they are copied as in the file", async ({
		page,
	}) => {
		await opens(page, "=script");
		await expect(taken(page)).toHaveCount(0);
		await page.mouse.move(...(await before(page, 2, 7)));
		await page.mouse.down();
		await page.mouse.move(...(await before(page, 4, 4)), { steps: 4 });
		await expect(button(page, "Copy 3 lines")).toBeVisible();
		await page.mouse.up();
		await expect(taken(page)).toHaveCount(3);
		expect(await copies(page)).toBe("csv\nimport math\nfrom");
		await expect(spoken(page)).toContainText("3 lines copied");
		// The other way round it is the same.
		await page.mouse.move(...(await before(page, 4, 4)));
		await page.mouse.down();
		await page.mouse.move(...(await before(page, 2, 7)), { steps: 4 });
		await page.mouse.up();
		expect(await copies(page)).toBe("csv\nimport math\nfrom");
		await page.mouse.click(...(await before(page, 9, 3)));
		await expect(taken(page)).toHaveCount(0);
		await page.keyboard.down("Shift");
		await page.mouse.click(...(await before(page, 9, 10)));
		await page.keyboard.up("Shift");
		expect(await copies(page)).toBe(line(9).slice(3, 10));
		await expect(button(page, "Copy 7 letters")).toBeVisible();
		await keys(page, "Escape");
		await expect(taken(page)).toHaveCount(0);
	});

	test("a second press takes the word, a third the line, and a number its line", async ({
		page,
	}) => {
		await opens(page, "=script");
		const place = await before(page, 12, 6);
		await page.mouse.dblclick(...place);
		expect(await copies(page)).toBe("read_profile");
		await page.waitForTimeout(600);
		await page.mouse.click(...place, { clickCount: 3 });
		expect(await copies(page)).toBe(`${line(12)}\n`);
		// Held after the second one it goes on by words.
		const [x, y] = await before(page, 4, 7);
		await page.mouse.move(x, y);
		await page.waitForTimeout(600);
		await page.mouse.down();
		await page.mouse.up();
		await page.mouse.down({ clickCount: 2 });
		await page.mouse.move(...(await before(page, 4, 17)), { steps: 3 });
		await page.mouse.up({ clickCount: 2 });
		expect(await copies(page)).toBe("pathlib import");
		const number = async (n: number) => {
			const box = await numbers(page)
				.filter({ hasText: new RegExp(`^${n}$`) })
				.boundingBox();
			return [(box?.x ?? 0) + 20, (box?.y ?? 0) + 9] as const;
		};
		await page.mouse.move(...(await number(8)));
		await page.mouse.down();
		await page.mouse.move(...(await number(9)), { steps: 3 });
		await page.mouse.up();
		expect(await copies(page)).toBe(`${line(8)}\n${line(9)}\n`);
		await expect(button(page, "Copy 2 lines")).toBeVisible();
		await page.mouse.down({ button: "right" });
		await page.mouse.up({ button: "right" });
		await expect(button(page, "Copy 2 lines")).toBeVisible();
	});

	test("it goes on beyond the edge, and a copy has also what was never shown", async ({
		page,
	}) => {
		await opens(page);
		await page.mouse.move(...(await before(page, 3, 0)));
		await page.mouse.down();
		const area = await text(page).boundingBox();
		if (!area) throw new Error("it is not there");
		await page.mouse.move(area.x + 200, area.y + area.height + 70, {
			steps: 3,
		});
		await expect.poll(async () => (await sight(page))[0]).toBeGreaterThan(60);
		await page.mouse.up();
		const [, last] = await sight(page);
		await page.waitForTimeout(150);
		expect(Math.abs((await sight(page))[1] - last)).toBeLessThan(3);
		const copied = (await copies(page)).split("\n");
		expect(copied[0]).toBe(LOG.line(2));
		expect(copied.slice(0, -1)).toEqual(
			copied.slice(0, -1).map((_, i) => LOG.line(i + 2)),
		);
		expect(copied.length).toBeGreaterThan(70);
		// All of it, and what is cut on the screen whole.
		await opens(page, "=long");
		await button(page, "Copy all 6 lines").click();
		await expect
			.poll(async () => (await pasted(page)).length)
			.toBe(
				[0, 1, 2, 3, 4, 5].reduce(
					(sum, at) => sum + TEXTS.long.line(at).length + 1,
					-1,
				),
			);
		await text(page).focus();
		await keys(page, "ControlOrMeta+a");
		await expect(button(page, "Copy 6 lines")).toBeVisible();
		await opens(page, "=huge");
		await button(page, "Copy all 2,400,000 lines").click();
		await expect(toast(page)).toContainText(
			"Not copied: that is more than the clipboard takes.",
			{ timeout: 60_000 },
		);
	});

	test("with Shift the keys take it, and a letter is never parted", async ({
		page,
	}) => {
		await opens(page, "=letters");
		await text(page).focus();
		await keys(page, "ArrowDown", "ArrowDown", "ArrowDown", "Home");
		for (let i = 0; i < 10; i++) await keys(page, "ArrowRight");
		await keys(page, "Shift+ArrowRight");
		expect(await copies(page)).toBe("✅");
		await keys(page, "End", "Shift+Home");
		await expect(spoken(page)).toContainText("46 letters selected");
		expect(await copies(page)).toBe(TEXTS.letters.line(3));
		await keys(page, "ArrowDown", "Home", "Shift+ArrowDown", "Shift+End");
		expect(await copies(page)).toBe("a\ttab\tand\tcolumns\n1\t22\t333");
		// What is not seen on a screen is seen here, and copied as it is.
		await expect(rows(page).nth(8)).toContainText("adminU+202E");
		await page.mouse.click(...(await before(page, 9, 3)), { clickCount: 3 });
		expect(await copies(page)).toBe(`${TEXTS.letters.line(8)}\n`);
	});
});

test.describe("finding in it", () => {
	test("what is found comes into sight while it is typed, and the steps lead through it and round", async ({
		page,
	}) => {
		await opens(page);
		const many = WARNS.length;
		await finds(page, "warn", `1/${many}`);
		await expect(hits(page).first()).toBeVisible();
		await expect(
			numbers(page).filter({ hasText: `${WARNS[0] + 1}` }),
		).toHaveCSS(
			"color",
			await page.evaluate(
				() => getComputedStyle(document.querySelector("main") as Element).color,
			),
		);
		await keys(page, "Enter");
		await finds(page, "warn", `2/${many}`);
		await isInSight(page, WARNS[1] + 1);
		await expect(spoken(page)).toContainText(
			`2 of ${many} lines, Line ${WARNS[1] + 1}: `,
		);
		await keys(page, "Shift+Enter", "Shift+Enter");
		await finds(page, "warn", `${many}/${many}`);
		await button(page, "Next").click();
		await finds(page, "warn", `1/${many}`);
		await button(page, "Previous").click();
		await finds(page, "warn", `${many}/${many}`);
		await expect(field(page)).toBeFocused();
		// Each place where one is has its mark beside the bar.
		const marks = await page.locator("[data-slot=text-found]").count();
		expect(marks).toBeGreaterThan(many / 2);
		expect(marks).toBeLessThanOrEqual(many);
		await keys(page, "ArrowDown");
		await expect(text(page)).toBeFocused();
		await keys(page, "F3");
		await expect(field(page).locator("..")).toContainText(`1/${many}`);
	});

	test("whoever only looked is brought back when the field is empty again, and who went on stays", async ({
		page,
	}) => {
		await opens(page);
		await text(page).hover();
		await page.mouse.wheel(0, ROW * 100);
		await begins(page, 100);
		const was = await sight(page);
		await finds(page, "OutOfMemory", "1/1");
		await isInSight(page, 4207);
		await expect(hits(page)).toHaveCount(1);
		await keys(page, "Escape");
		await expect.poll(() => sight(page)).toEqual(was);
		await expect(hits(page)).toHaveCount(0);
		await finds(page, "OutOfMemory", "1/1");
		await keys(page, "Enter");
		await button(page, "Clear").click();
		await expect(field(page)).toHaveValue("");
		await expect(field(page)).toBeFocused();
		await expect(hits(page)).toHaveCount(0);
		await isInSight(page, 4207);
	});

	test("a number leads to its line where the file does not have it, and what is nowhere is said to be", async ({
		page,
	}) => {
		await opens(page);
		await field(page).fill("line 2,000");
		await isInSight(page, 2000);
		await expect(field(page).locator("..")).toContainText("line");
		await expect(spoken(page)).toContainText("Line 2,000: ");
		// Here the file has these words itself.
		await finds(page, "line 212", "1/1");
		await isInSight(page, 4201);
		await finds(page, "nowhere", "0");
		await expect(spoken(page)).toContainText("No line has nowhere");
		await keys(page, "Enter");
		await expect(hits(page)).toHaveCount(0);
	});

	test("what stands behind the end of what is given of a line is found there", async ({
		page,
	}) => {
		await opens(page, "=long");
		await finds(page, "RNA-777", "1/1");
		await expect(hits(page)).toHaveCount(1);
		await expect(hits(page)).toBeInViewport();
		const box = await hits(page).boundingBox();
		const [x, y] = [(box?.x ?? 0) + 3, (box?.y ?? 0) + 8];
		await page.mouse.dblclick(x, y);
		expect(await copies(page)).toBe("RNA");
		await button(page, "Wrap long lines").click();
		await finds(page, "RNA-888", "1/1");
		await expect(hits(page)).toBeInViewport();
	});

	test("where it cannot be looked for now it can be again", async ({
		page,
	}) => {
		await opens(page);
		await inTest(page, { fails: true });
		await field(page).fill("loss");
		const why = page
			.getByRole("main")
			.getByText("The file is missing or cannot be read.");
		await expect(why).toBeVisible();
		await inTest(page, { fails: false });
		await button(page, "Read it again").click();
		await expect(why).toHaveCount(0);
		await expect(hits(page).first()).toBeVisible();
		await expect(text(page)).toBeFocused();
	});
});

test.describe("a file that changes", () => {
	test("where it has grown it is read on when somebody wants that", async ({
		page,
	}) => {
		await opens(page);
		await text(page).focus();
		await expect(button(page, "Read on")).toHaveCount(0);
		await inTest(page, { added: 200 });
		const mac = process.platform === "darwin";
		await keys(page, mac ? "Meta+ArrowDown" : "Control+End");
		const more = button(page, "Read on");
		await expect(more).toBeInViewport({ ratio: 1 });
		await expect(numbers(page).last()).toHaveText("4207");
		await more.click();
		await expect(more).toHaveCount(0);
		await expect(numbers(page).last()).toHaveText("4407");
		await expect(text(page)).toBeFocused();
		await expect(field(page)).toHaveAttribute(
			"placeholder",
			"Find in 4,407 lines",
		);
	});

	test("while it is written it is followed at its end, and nowhere else", async ({
		page,
	}) => {
		await opens(page, "&file=live");
		// Somebody who opens it wants to see what comes.
		const last = async () => (await sight(page))[1];
		const was = await last();
		expect(was).toBeGreaterThan(4200);
		await expect.poll(last, { timeout: 15_000 }).toBeGreaterThan(was + 3);
		await expect(button(page, "Read on")).toHaveCount(0);
		// What somebody takes stays under the pointer.
		const now = await sight(page);
		await page.mouse.click(...(await before(page, now[0] + 4, 5)));
		const stays = await sight(page);
		const all = async () =>
			Number(
				/[\d,]+/
					.exec((await field(page).getAttribute("placeholder")) ?? "")?.[0]
					.replaceAll(",", ""),
			);
		const many = await all();
		await expect.poll(all, { timeout: 15_000 }).toBeGreaterThan(many + 3);
		expect((await sight(page))[0]).toBe(stays[0]);
		await text(page).hover();
		await page.mouse.wheel(0, 9999);
		await expect.poll(last).toBeGreaterThan(stays[1]);
	});

	test("where it has become another one it is shown as it is now, at the same place", async ({
		page,
	}) => {
		await opens(page);
		await field(page).fill("step 100/");
		await expect(hits(page).first()).toBeVisible();
		await keys(page, "Enter", "Enter", "Enter");
		const was = await sight(page);
		await inTest(page, { version: 2 });
		await field(page).fill("step 100/5");
		await expect(toast(page)).toContainText(
			"The file has changed: this is its text now.",
		);
		await expect(field(page)).toHaveValue("step 100/5");
		await expect(hits(page).first()).toBeVisible();
		expect(Math.abs((await sight(page))[0] - was[0])).toBeLessThan(120);
	});

	test("what has to be known of it stands over it", async ({ page }) => {
		await opens(page, "&file=changed,gone");
		await expect(
			page
				.getByRole("main")
				.getByText(/^The version you opened is gone.*added to the project\.$/),
		).toBeVisible();
		await page.goto("/?text&file=refused");
		await expect(
			page
				.getByRole("main")
				.getByText("The file is missing or cannot be read."),
		).toBeVisible({ timeout: 30_000 });
		await button(page, "Read it again").click();
		await expect(numbers(page).first()).toHaveText("1");
		await expect(text(page)).toBeFocused();
	});
});

test.describe("with the colours of the system", () => {
	test.use({ colorScheme: "dark" });
	test("what is selected and what was found are told apart from the rest", async ({
		page,
	}) => {
		await page.emulateMedia({ forcedColors: "active" });
		await opens(page);
		await finds(page, "epoch 1 step 10/", "1/1");
		const word = rows(page).getByText("epoch 1 step 10/", { exact: true });
		const ground = () =>
			word.evaluate((at) => getComputedStyle(at).backgroundColor);
		const found = await ground();
		expect(found).not.toBe("rgba(0, 0, 0, 0)");
		const box = await word.boundingBox();
		await page.mouse.click((box?.x ?? 0) + 4, (box?.y ?? 0) + 6, {
			clickCount: 3,
		});
		await expect.poll(ground).not.toBe(found);
	});
});
