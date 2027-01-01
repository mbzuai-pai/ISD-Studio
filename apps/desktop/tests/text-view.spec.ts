// The text viewer on its development page (docs/design/design-system.md, section 6, "Viewers").
import { expect, type Locator, type Page, test } from "@playwright/test";
import { TEXTS } from "../src/viewers/text/dev/made";
import { hitsIn } from "../src/viewers/text/text";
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
		await page.mouse.wheel(0, 900);
		// It came whole when somebody came to it.
		await expect(more).toHaveCount(0);
		await expect(rows(page).last()).toContainText("0123456789");
		await text(page).focus();
		await keys(page, "ControlOrMeta+End");
		await expect(more).toHaveAccessibleName("Show all of line 5");
		await more.click();
		await expect(toast(page)).toContainText(
			"No more than 200,000 characters of a line are shown. A press on its number takes all of it.",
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

	test("however slowly somebody scrolls, it goes as far as they do", async ({
		page,
	}) => {
		await opens(page);
		await text(page).hover();
		const scrolls = async (by: number) => {
			for (let i = 0; i < 40; i++) {
				await page.mouse.wheel(0, by);
				await page.evaluate(
					() => new Promise((done) => requestAnimationFrame(done)),
				);
			}
		};
		await scrolls(5);
		// Eleven rows and two pixels of one.
		const y = async () =>
			((await rows(page).first().boundingBox())?.y ?? 0) -
			((await text(page).boundingBox())?.y ?? 0);
		await expect.poll(y).toBe(-2);
		expect((await numbers(page).first().textContent()) ?? "").toBe("12");
		await scrolls(-5);
		await expect.poll(y).toBe(0);
		await begins(page, 1);
		// As slowly goes who draws a selection just beyond the edge.
		await page.mouse.move(...(await before(page, 3, 0)));
		await page.mouse.down();
		const area = await text(page).boundingBox();
		if (!area) throw new Error("it is not there");
		await page.mouse.move(area.x + 200, area.y + area.height + 2, { steps: 3 });
		await expect.poll(async () => (await sight(page))[0]).toBeGreaterThan(8);
		await page.mouse.up();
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

	test("where lines go on to the side the last one stands over the bar for that", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 480, height: 420 });
		await opens(page, "=script");
		await text(page).hover();
		await page.mouse.wheel(0, 9999);
		await expect(numbers(page).last()).toHaveText(`${SCRIPT.count}`);
		const [area, last] = await Promise.all([
			text(page).boundingBox(),
			rows(page).last().boundingBox(),
		]);
		const foot = (area?.y ?? 0) + (area?.height ?? 0);
		const under = foot - (last?.y ?? 0) - (last?.height ?? 0);
		// The bar, and the room that is under the last line anyway.
		expect(under).toBeGreaterThanOrEqual(21);
		expect(under).toBeLessThan(24);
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
		// The first key only shows where that is.
		await expect(spoken(page)).toContainText("Line 21: ");
		await keys(page, mac ? "Meta+ArrowDown" : "Control+End");
		await expect(numbers(page).last()).toHaveText(`${SCRIPT.count}`);
		await keys(page, mac ? "Meta+ArrowUp" : "Control+Home");
		await begins(page, 1);
		// And out of it: no key is caught.
		await keys(page, "Shift+Tab");
		await expect(text(page)).not.toBeFocused();
	});
});

test.describe("what is not here yet", () => {
	test("a line is told once it is there, and not as an empty one", async ({
		page,
	}) => {
		await opens(page, "&file=slow");
		await text(page).focus();
		const mac = process.platform === "darwin";
		await keys(page, mac ? "Meta+ArrowDown" : "Control+End");
		await expect(spoken(page)).toContainText("Line 4,207: ");
		await expect(spoken(page)).not.toContainText("empty");
	});

	test("the end of a line that is here in part is its end all the same", async ({
		page,
	}) => {
		const [records, sequence] = [1, 2].map(TEXTS.long.line);
		const letters = /[ACGU]{99,}/.exec(sequence)?.[0] ?? "";
		const all = `Copy ${letters.length.toLocaleString("en-US")} characters`;
		for (const file of ["", "&file=slow"]) {
			await opens(page, `=long${file}`);
			await text(page).focus();
			await keys(page, "ArrowDown", "End", "Shift+Home");
			expect(await copies(page)).toBe(records);
			await keys(page, "End", "Shift+ArrowLeft");
			expect(await copies(page)).toBe(records.slice(-1));
			// A word does not end where what is here of it does, however soon it is copied.
			await page.mouse.dblclick(...(await before(page, 3, 30)));
			expect(await copies(page)).toBe(letters);
			await expect(button(page, all)).toBeVisible();
			await keys(page, "ControlOrMeta+a", "Escape");
		}
	});

	test("of a line that is never shown whole its end is its end too", async ({
		page,
	}) => {
		await opens(page, "=long");
		const line = TEXTS.long.line(4);
		expect(line.length).toBeGreaterThan(200_000);
		await page.mouse.click(...(await before(page, 5, 20)));
		await keys(page, "Shift+End");
		expect(await copies(page)).toBe(line.slice(20));
		await expect(
			button(
				page,
				`Copy ${(line.length - 20).toLocaleString("en-US")} characters`,
			),
		).toBeVisible();
		await keys(page, "Shift+Home");
		expect(await copies(page)).toBe(line.slice(0, 20));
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
		// Who points at a place knows where it is.
		await expect(caret(page)).toHaveCount(1);
		await expect(caret(page)).toBeHidden();
		await page.keyboard.down("Shift");
		await page.mouse.click(...(await before(page, 9, 10)));
		await page.keyboard.up("Shift");
		expect(await copies(page)).toBe(line(9).slice(3, 10));
		await expect(button(page, "Copy 7 characters")).toBeVisible();
		// With nothing to let go Escape is for what the file is shown in.
		await page.evaluate(() => {
			window.name = "";
			window.addEventListener("keydown", ({ key }) => {
				window.name += key;
			});
		});
		await keys(page, "Escape");
		await expect(taken(page)).toHaveCount(0);
		await keys(page, "Escape");
		expect(await page.evaluate(() => window.name)).toBe("Escape");
	});

	test("the end of a line is taken too, and is seen to be where the line has nothing else", async ({
		page,
	}) => {
		await opens(page, "=script");
		const all = Array.from({ length: SCRIPT.count }, (_, i) => line(i + 1));
		const empty = all.indexOf("") + 1;
		expect(all[empty - 2].length).toBeGreaterThan(5);
		await page.mouse.move(...(await before(page, empty - 1, 4)));
		await page.mouse.down();
		await page.mouse.move(...(await before(page, empty + 1, 0)), { steps: 4 });
		await page.mouse.up();
		await expect(taken(page)).toHaveCount(2);
		const wide = await taken(page).evaluateAll((all) =>
			all.map((one) => one.getBoundingClientRect().width),
		);
		const [from, to] = [
			await before(page, empty - 1, 4),
			await before(page, empty - 1, all[empty - 2].length),
		];
		expect(wide[1]).toBeGreaterThan(4);
		expect(wide[0]).toBeCloseTo(to[0] - from[0] + wide[1], 0);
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
		// Back from there the word that it began with stays whole.
		await page.mouse.move(...(await before(page, 4, 17)));
		await page.waitForTimeout(600);
		await page.mouse.down();
		await page.mouse.up();
		await page.mouse.down({ clickCount: 2 });
		await page.mouse.move(x, y, { steps: 3 });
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
		await inTest(page, { asked: [] });
		const copy = button(page, /^All 2,400,000 lines: that is more than/);
		await expect(copy).toHaveAttribute("aria-disabled", "true");
		await copy.press("Enter");
		await expect(toast(page)).toContainText(
			"Not copied: that is more than the clipboard takes.",
		);
		// At once, and not when most of it has been read.
		expect(await page.evaluate(() => window.textDev?.asked)).toEqual([]);
	});

	test("just beyond the edge it goes on no slower than somebody can see", async ({
		page,
	}) => {
		await opens(page);
		await page.mouse.move(...(await before(page, 3, 0)));
		await page.mouse.down();
		const area = await text(page).boundingBox();
		if (!area) throw new Error("it is not there");
		await page.mouse.move(area.x + 200, area.y + area.height + 1, {
			steps: 3,
		});
		await expect
			.poll(async () => (await sight(page))[0], { timeout: 4000 })
			.toBeGreaterThan(8);
		await page.mouse.up();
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
		await expect(spoken(page)).toContainText("39 characters selected");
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
			`2 of ${many}, Line ${WARNS[1] + 1}: `,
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
		// Who has scrolled from there went on too.
		await finds(page, "epoch 3 step 0/", "1/1");
		await text(page).hover();
		await page.mouse.wheel(0, ROW * 9);
		const on = await sight(page);
		expect(on[0]).toBeGreaterThan(95);
		await field(page).fill("");
		await expect(field(page).locator("..")).not.toContainText("1/1");
		await expect(hits(page)).toHaveCount(0);
		expect(await sight(page)).toEqual(on);
		await finds(page, "OutOfMemory", "1/1");
		// That can still be the count of the word before.
		await isInSight(page, 4207);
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
		await finds(page, "nowhere", "None");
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
		// Of a long line it is the place that is told.
		await expect(spoken(page)).toContainText("RNA-777");
		const box = await hits(page).boundingBox();
		const [x, y] = [(box?.x ?? 0) + 3, (box?.y ?? 0) + 8];
		await page.mouse.dblclick(x, y);
		expect(await copies(page)).toBe("RNA");
		await button(page, "Wrap long lines").click();
		await finds(page, "RNA-888", "1/1");
		await expect(hits(page)).toBeInViewport();
		// Also in a line that nobody was led to.
		await inTest(page, { asked: [] });
		await finds(page, "probe-7", "1/2");
		await expect
			.poll(() =>
				page.evaluate(() =>
					window.textDev?.asked.some(({ from, whole }) => whole && from === 4),
				),
			)
			.toBe(true);
	});

	test("an answer that comes after the next one is not taken for it", async ({
		page,
	}) => {
		await opens(page);
		await inTest(page, { late: "WARN", asked: [] });
		await field(page).fill("WARN");
		await expect
			.poll(() =>
				page.evaluate(() =>
					window.textDev?.asked.some(({ find }) => find === "WARN"),
				),
			)
			.toBe(true);
		await finds(page, "epoch 1 step 10/", "1/1");
		await page.waitForTimeout(1700);
		await expect(field(page).locator("..")).toContainText("1/1");
	});

	test("the steps go through all that a line has of it, and the one where somebody is stands out", async ({
		page,
	}) => {
		await opens(page, "=long");
		await field(page).fill("RNA-00");
		await expect(page.getByText("1/9", { exact: true })).toBeVisible();
		/** Where it is that somebody is on, among those that are drawn. */
		const on = () =>
			hits(page).evaluateAll((all) =>
				all
					.filter((hit) => hit.matches("[data-on]"))
					.map((hit) => all.indexOf(hit)),
			);
		await expect.poll(on).toEqual([0]);
		const spot = () => caret(page).boundingBox();
		const first = await spot();
		await field(page).press("Enter");
		await expect.poll(on).toEqual([1]);
		await expect(page.getByText("2/9", { exact: true })).toBeVisible();
		const colours = await hits(page).evaluateAll((all) =>
			all.map((hit) => getComputedStyle(hit).backgroundColor),
		);
		expect(colours.filter((one) => one === colours[1])).toHaveLength(1);
		// Nine of them: RNA-001 to RNA-009, and round.
		for (let i = 0; i < 7; i++) await field(page).press("Enter");
		const ninth = await text(page).evaluate(
			(area) => area.querySelector("[data-on]")?.parentElement?.textContent,
		);
		expect(ninth).toContain("RNA-009");
		await field(page).press("Enter");
		await expect.poll(on).toEqual([0]);
		expect(await spot()).toEqual(first);
		await field(page).press("Shift+Enter");
		await expect.poll(on).not.toEqual([0]);
		await expect(rows(page).nth(1)).toContainText("RNA-009");
		// Once more after the lines are wrapped it is still in sight.
		await button(page, "Wrap long lines").click();
		await expect(text(page).locator("[data-on]")).toBeInViewport();
		await button(page, "Wrap long lines").click();
		await expect(text(page).locator("[data-on]")).toBeInViewport();
	});

	test("in millions of lines it is found from where somebody is, and both ways round", async ({
		page,
	}) => {
		test.slow();
		await opens(page, "=huge");
		await field(page).fill(":2000000");
		await expect
			.poll(async () => (await sight(page))[0])
			.toBeGreaterThan(1_999_000);
		await text(page).click({ position: { x: 300, y: 100 } });
		await field(page).fill("WARN");
		const nth = async () => {
			const text = await page.getByText(/^[\d,]+\/23,459$/).textContent();
			return Number(text?.split("/")[0].replaceAll(",", ""));
		};
		await expect.poll(nth, { timeout: 20_000 }).toBeGreaterThan(19_000);
		const near = await sight(page);
		expect(near[0]).toBeGreaterThan(1_999_000);
		const was = await nth();
		await field(page).press("Enter");
		await expect.poll(nth).toBe(was + 1);
		// Marks say nothing where it is nearly everywhere.
		await expect(page.locator("[data-slot=text-found]")).toHaveCount(0);
		await field(page).fill(":1");
		await begins(page, 1);
		// Who has said so is there, and the field is free.
		await field(page).press("Enter");
		await expect(text(page)).toBeFocused();
		await expect(field(page)).toHaveValue("");
		await begins(page, 1);
		await field(page).fill("WARN");
		await expect.poll(nth, { timeout: 20_000 }).toBe(1);
		await field(page).press("Shift+Enter");
		await expect.poll(nth, { timeout: 20_000 }).toBe(23_459);
		expect((await sight(page))[1]).toBeGreaterThan(2_399_900);
		await field(page).press("Enter");
		await expect.poll(nth, { timeout: 20_000 }).toBe(1);
		// Among these one goes on by their order, also to one that was not named until then.
		await button(page, "Only matching lines").click();
		await field(page).press("Shift+Enter");
		await expect.poll(nth, { timeout: 20_000 }).toBe(23_459);
	});

	test("in millions of lines none is passed over from where somebody has gone meanwhile", async ({
		page,
	}) => {
		test.slow();
		await opens(page, "=huge");
		await finds(page, "WARN", "1/23,459");
		// Far behind those that are named by now.
		const bar = page.locator("[data-slot=bar-thumb]").last();
		const box = await bar.boundingBox();
		const [x, y] = [(box?.x ?? 0) + 3, (box?.y ?? 0) + 5];
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x, y + 250, { steps: 5 });
		await page.mouse.up();
		await expect.poll(async () => (await sight(page))[0]).toBeGreaterThan(1e6);
		await expect(rows(page).first()).toContainText("loss");
		const [, last] = await sight(page);
		await page.mouse.click(...(await before(page, last - 3, 5)));
		/** The line that somebody has come to. */
		const on = async () => {
			const all = await hits(page).evaluateAll((all) =>
				all.flatMap((hit) =>
					hit.matches("[data-on]")
						? hit
								.closest("[data-slot=text-row]")
								?.querySelector("[data-slot=text-number]")?.textContent
						: [],
				),
			);
			return Number(all[0] ?? 0);
		};
		const { line: given } = TEXTS.huge;
		let next = last - 2;
		while (!given(next).includes("WARN")) next++;
		await field(page).press("Enter");
		await expect.poll(on, { timeout: 20_000 }).toBe(next + 1);
		let was = next - 1;
		while (!given(was).includes("WARN")) was--;
		await field(page).press("Shift+Enter");
		await expect.poll(on, { timeout: 20_000 }).toBe(was + 1);
	});

	test("whoever is behind the last line that has it is at that one, where only those are shown", async ({
		page,
	}) => {
		await opens(page);
		await finds(page, "epoch 1 ", "1/");
		await text(page).focus();
		const mac = process.platform === "darwin";
		await keys(page, mac ? "Meta+ArrowDown" : "Control+End");
		const [end] = await sight(page);
		await button(page, "Only matching lines").click();
		const all = Array.from({ length: LOG.count }, (_, at) => at + 1).filter(
			(at) => LOG.line(at - 1).includes("epoch 1 "),
		);
		expect(all.at(-1)).toBeLessThan(end);
		await expect.poll(async () => (await sight(page))[1]).toBe(all.at(-1));
	});

	test("only the lines that have it can be shown, with their numbers, and somebody stays at theirs", async ({
		page,
	}) => {
		await opens(page);
		await field(page).fill("warn");
		await expect(hits(page).first()).toBeVisible();
		await keys(page, "Enter", "Enter");
		const count = (nth: number) =>
			expect(field(page).locator("..")).toContainText(`${nth}/${WARNS.length}`);
		await count(3);
		const isOnly = button(page, "Only matching lines");
		await expect(isOnly).toHaveAttribute("aria-pressed", "false");
		await isOnly.click();
		await expect(isOnly).toHaveAttribute("aria-pressed", "true");
		await expect(numbers(page).first()).toHaveText(`${WARNS[0] + 1}`);
		const shown = (await numbers(page).allTextContents()).map(Number);
		expect(shown.length).toBeGreaterThan(5);
		expect(shown).toEqual(WARNS.slice(0, shown.length).map((line) => line + 1));
		await count(3);
		await field(page).press("Enter");
		await count(4);
		// What is taken and copied are these.
		await text(page).focus();
		await keys(page, "ControlOrMeta+a", "ControlOrMeta+c");
		await expect.poll(() => pasted(page)).toBe(WARNS.map(LOG.line).join("\n"));
		await keys(page, "Escape");
		await field(page).focus();
		await keys(page, "Enter");
		await count(1);
		await keys(page, "Enter", "Enter", "Enter");
		await count(4);
		await isOnly.click();
		await count(4);
		await isInSight(page, WARNS[3] + 1);
		await expect.poll(async () => (await sight(page))[0]).toBeGreaterThan(200);
		// And without the word there are all of them, where somebody was.
		await isOnly.click();
		await expect(numbers(page).first()).toHaveText(`${WARNS[0] + 1}`);
		await field(page).press("Escape");
		await expect(text(page)).toBeFocused();
		await expect(isOnly).toHaveCount(0);
		await isInSight(page, WARNS[3] + 1);
		const inSight = async () => {
			const [from, to] = await sight(page);
			return to - from;
		};
		await expect.poll(inSight).toBeLessThan(30);
		expect(await inSight()).toBeGreaterThan(10);
	});

	test("of several in one line each is counted, and gone to", async ({
		page,
	}) => {
		const placesIn = ({ count, line }: (typeof TEXTS)["long"], find: string) =>
			Array.from({ length: count }, (_, at) => hitsIn(line(at), find).length);
		const sum = (of: readonly number[]) => of.reduce((sum, n) => sum + n, 0);
		const at = (of: string) =>
			expect(field(page).locator("..")).toContainText(of);
		await opens(page, "=long");
		const inLong = placesIn(TEXTS.long, "gga");
		expect(Math.max(...inLong)).toBeGreaterThan(20);
		const all = sum(inLong);
		await finds(page, "gga", `1/${all}`);
		await keys(page, "Enter", "Enter");
		await at(`3/${all}`);
		await keys(page, "Shift+Enter");
		await at(`2/${all}`);
		// Round, from the first to the last.
		await keys(page, "Shift+Enter", "Shift+Enter");
		await at(`${all}/${all}`);
		// And those of the lines before count, each as often as it has them.
		await opens(page, "=script");
		const inLines = placesIn(TEXTS.script, "pa").filter((n) => n > 0);
		const first = inLines.findIndex((n) => n > 1);
		const before = sum(inLines.slice(0, first + 1));
		expect(before).toBeGreaterThan(first + 1);
		await finds(page, "pa", `1/${sum(inLines)}`);
		for (let i = 0; i < before; i++) await keys(page, "Enter");
		await at(`${before + 1}/${sum(inLines)}`);
		// Nobody is brought to another one of the line by seeing only these lines, or all of them again.
		await keys(page, "Shift+Enter");
		const isOnly = button(page, "Only matching lines");
		for (const pressed of ["true", "false"]) {
			await isOnly.click();
			await expect(isOnly).toHaveAttribute("aria-pressed", pressed);
			await keys(page, "Shift+Enter", "Enter");
			await at(`${before}/${sum(inLines)}`);
		}
	});

	test("a whole line that somebody took among them is the one where they are in the file", async ({
		page,
	}) => {
		await opens(page);
		await finds(page, "validation", "1/");
		const isOnly = button(page, "Only matching lines");
		await isOnly.click();
		await expect(isOnly).toHaveAttribute("aria-pressed", "true");
		const fifth = numbers(page).nth(4);
		await expect(fifth).toBeVisible();
		const line = Number(await fifth.textContent());
		expect(LOG.line(line - 1)).toContain("validation");
		await fifth.click();
		await expect(taken(page)).toHaveCount(1);
		await expect(field(page).locator("..")).toContainText("5/");
		await isOnly.click();
		await expect(field(page).locator("..")).toContainText("5/");
		await expect(text(page).locator("[data-on]")).toBeInViewport();
		const on = text(page).locator("[data-slot=text-row]:has([data-on])");
		await expect(on.locator("[data-slot=text-number]")).toHaveText(`${line}`);
	});

	test("nothing but the field grows or moves while somebody looks for something, and the steps have room in a narrow pane", async ({
		page,
	}) => {
		await opens(page);
		const copy = button(
			page,
			`Copy all ${LOG.count.toLocaleString("en-US")} lines`,
		);
		const was = await copy.boundingBox();
		const room = await field(page).boundingBox();
		await finds(page, "warn", `1/${WARNS.length}`);
		await expect(button(page, "Only matching lines")).toBeVisible();
		expect(await copy.boundingBox()).toEqual(was);
		expect(await field(page).boundingBox()).toEqual(room);
		await page.setViewportSize({ width: 420, height: 420 });
		await button(page, "Next").click();
		await expect(field(page).locator("..")).toContainText(`2/${WARNS.length}`);
		const [input, next] = [
			await field(page).boundingBox(),
			await button(page, "Next").boundingBox(),
		];
		// The words have room beside what stands in the field.
		expect((next?.x ?? 0) - (input?.x ?? 0)).toBeGreaterThan(130);
	});

	test("at the end of a long line its button is whole, and quiet letters are as bright as the others where they are taken", async ({
		page,
	}) => {
		await opens(page, "=long");
		await text(page).hover();
		await page.mouse.wheel(999_999, 0);
		const more = text(page).locator("[data-slot=text-more]").first();
		await expect(more).toBeVisible();
		const end = async (of: Locator) => {
			const box = await of.boundingBox();
			return (box?.x ?? 0) + (box?.width ?? 0);
		};
		expect(await end(more)).toBeLessThan((await end(text(page))) - 10);
		await opens(page);
		const colour = (words: string) =>
			rows(page)
				.nth(2)
				.getByText(words, { exact: false })
				.first()
				.evaluate((at) => getComputedStyle(at).color);
		const [time, loss] = [await colour("2026-07-04"), await colour("loss")];
		expect(time).not.toBe(loss);
		await numbers(page).nth(2).click();
		await expect.poll(() => colour("2026-07-04")).toBe(loss);
	});

	test("a press on a mark beside the bar leads to what it stands for", async ({
		page,
	}) => {
		await opens(page);
		await finds(page, "warn", `1/${WARNS.length}`);
		const marks = page.locator("[data-slot=text-found]");
		// Each has its own place: where two lay over each other one would look brighter.
		const edges = await marks.evaluateAll((all) =>
			all.map((mark) => {
				const { top, bottom } = mark.getBoundingClientRect();
				return [Math.round(top), Math.round(bottom)];
			}),
		);
		for (const [i, [top]] of edges.entries())
			expect(top).toBeGreaterThanOrEqual(edges[i - 1]?.[1] ?? 0);
		const at = await marks.nth(12).boundingBox();
		if (!at) throw new Error("no mark");
		const part =
			(at.y - ((await text(page).boundingBox())?.y ?? 0)) /
			((await text(page).boundingBox())?.height ?? 1);
		await page.mouse.click(at.x + 4, at.y + 1);
		await expect(text(page).locator("[data-on]")).toBeInViewport();
		const on = text(page).locator("[data-slot=text-row]:has([data-on])");
		const line = Number(
			await on.locator("[data-slot=text-number]").textContent(),
		);
		expect(WARNS).toContain(line - 1);
		expect(Math.abs(line / LOG.count - part)).toBeLessThan(0.02);
		// Beside them it is a bar as any other.
		const [from] = await sight(page);
		const tops = await marks.evaluateAll((all) =>
			all.map((mark) => mark.getBoundingClientRect().top),
		);
		const free = tops.find(
			(top, i) => top > at.y + 40 && (tops[i + 1] ?? 0) > top + 14,
		);
		await page.mouse.click(at.x + 4, (free ?? 0) + 8);
		await expect.poll(async () => (await sight(page))[0]).toBeGreaterThan(from);
		expect((await sight(page))[0]).toBeLessThan(from + 30);
	});

	test("a number that is also a word of the file leads to its line too", async ({
		page,
	}) => {
		await opens(page);
		await field(page).fill("2000");
		await expect(hits(page).first()).toBeVisible();
		const line = button(page, "Go to line 2,000");
		await line.click();
		await isInSight(page, 2000);
		await expect(line).toHaveCount(0);
		// Whoever goes on to the next one of these did not mean it, and nothing of it lies over the text when somebody is there.
		await field(page).fill("200");
		await expect(button(page, "Go to line 200")).toBeVisible();
		await field(page).press("Enter");
		await expect(button(page, "Go to line 200")).toHaveCount(0);
		await field(page).fill("2000");
		await expect(line).toBeVisible();
		await text(page).focus();
		await expect(line).toBeHidden();
		// On a Mac as in other editors.
		if (process.platform === "darwin") {
			await text(page).focus();
			await keys(page, "Control+g");
			await expect(field(page)).toBeFocused();
			await page.keyboard.type("77");
			await isInSight(page, 77);
			await expect(caret(page)).toHaveCount(1);
			// The log has ":1" in many lines: that is not what is meant.
			await field(page).fill(":1");
			await begins(page, 1);
			await expect(hits(page)).toHaveCount(0);
		}
	});

	test("what is selected is what is looked for next, and Escape leads back to the text", async ({
		page,
	}) => {
		await opens(page, "=script");
		await field(page).fill("path");
		await expect(hits(page).first()).toBeVisible();
		await page.mouse.dblclick(...(await before(page, 12, 6)));
		await keys(page, "ControlOrMeta+f");
		await expect(field(page)).toBeFocused();
		await expect(field(page)).toHaveValue("read_profile");
		// The next key takes its place, however soon it comes.
		await keys(page, "Escape");
		await page.mouse.dblclick(...(await before(page, 12, 6)));
		await keys(page, "ControlOrMeta+f", "x");
		await expect(field(page)).toHaveValue("x");
		await keys(page, "Escape");
		await page.waitForTimeout(600);
		await page.mouse.dblclick(...(await before(page, 12, 6)));
		const isTaken = await text(page).evaluate((at, isMac) => {
			const key = { key: "f", bubbles: true, cancelable: true };
			at.dispatchEvent(
				new KeyboardEvent("keydown", {
					...key,
					...(isMac ? { metaKey: true } : { ctrlKey: true }),
				}),
			);
			const field = document.activeElement as HTMLInputElement;
			return field.value.slice(
				field.selectionStart ?? 0,
				field.selectionEnd ?? 0,
			);
		}, process.platform === "darwin");
		expect(isTaken).toBe("read_profile");
		await keys(page, "Escape");
		await expect(field(page)).toHaveValue("");
		await expect(text(page)).toBeFocused();
		await keys(page, "Escape", "Escape");
		// A button takes the keys from nobody.
		await button(page, `Copy all ${SCRIPT.count} lines`).click();
		await keys(page, "ControlOrMeta+f");
		await expect(field(page)).toBeFocused();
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
	test("where it has grown it is read on by itself, and nobody is moved by that", async ({
		page,
	}) => {
		await opens(page);
		await text(page).focus();
		const toEnd = button(page, "To the end");
		// How a run ended is at the end of its log.
		await expect(toEnd).toBeVisible();
		const mac = process.platform === "darwin";
		await keys(page, mac ? "Meta+ArrowDown" : "Control+End");
		await expect(numbers(page).last()).toHaveText("4207");
		const was = await rows(page).first().boundingBox();
		const grows = (added: number) =>
			page.evaluate((added) => {
				if (window.textDev) window.textDev.added = added;
				// Whoever comes back to the window sees it as it is now.
				window.dispatchEvent(new Event("focus"));
			}, added);
		await grows(200);
		await expect(field(page)).toHaveAttribute(
			"placeholder",
			"Find in 4,407 lines",
		);
		// Nothing of what came is passed by.
		expect(await rows(page).first().boundingBox()).toEqual(was);
		await text(page).hover();
		await page.mouse.wheel(0, ROW * 3);
		await expect(numbers(page).last()).toHaveText(/^42(09|1\d)$/);
		await toEnd.click();
		await expect(toEnd).toHaveCount(0);
		await expect(numbers(page).last()).toHaveText("4407");
		await expect(text(page)).toBeFocused();
		// Who went there wants to see what comes.
		await grows(300);
		await expect(numbers(page).last()).toHaveText("4507");
		await expect(toEnd).toHaveCount(0);
	});

	test("it is looked at again without anybody who asks", async ({ page }) => {
		test.slow();
		await opens(page);
		await inTest(page, { added: 50 });
		await expect(field(page)).toHaveAttribute(
			"placeholder",
			"Find in 4,257 lines",
			{ timeout: 20_000 },
		);
		// An answer that says that it goes on is reason enough.
		await inTest(page, { added: 80 });
		await field(page).fill("epoch");
		await expect(hits(page).first()).toBeVisible();
		await expect(field(page)).toHaveAttribute(
			"placeholder",
			"Find in 4,287 lines",
			{ timeout: 3_000 },
		);
	});

	test("what somebody looks at is not pushed away by what comes", async ({
		page,
	}) => {
		await opens(page, "&file=live");
		await field(page).fill("epoch");
		const count = page.getByText(/^[\d,]+\/[\d,]+$/);
		await expect(count).toBeVisible();
		const was = await sight(page);
		const all = async () =>
			Number((await count.textContent())?.replace(/^.*\/|\D/g, ""));
		const many = await all();
		await expect.poll(all, { timeout: 15_000 }).toBeGreaterThan(many);
		expect(await sight(page)).toEqual(was);
		await expect(button(page, "To the end")).toBeVisible();
		// Nor do lines that have it go away while there are more of them.
		await button(page, "Only matching lines").click();
		await expect(numbers(page).first()).not.toHaveText(`${was[0]}`);
		const more = await all();
		const isBlank = await page.evaluate(
			() =>
				new Promise((done) => {
					let blank = 0;
					const began = performance.now();
					const looks = () => {
						blank += document.querySelectorAll(
							"[data-slot=text-awaited]",
						).length;
						if (performance.now() - began < 3500) requestAnimationFrame(looks);
						else done(blank > 0);
					};
					looks();
				}),
		);
		expect(isBlank).toBe(false);
		expect(await all()).toBeGreaterThan(more);
	});

	test("while it is written it is followed at its end, and nowhere else", async ({
		page,
	}) => {
		await opens(page, "&file=live");
		const all = async () =>
			Number(
				/[\d,]+/
					.exec((await field(page).getAttribute("placeholder")) ?? "")?.[0]
					.replaceAll(",", ""),
			);
		// Somebody who opens it wants to see what comes.
		const last = async () => (await sight(page))[1];
		const was = await last();
		expect(was).toBeGreaterThan(4200);
		await expect.poll(last, { timeout: 15_000 }).toBeGreaterThan(was + 3);
		await expect(button(page, "To the end")).toHaveCount(0);
		// What somebody takes stays under the pointer.
		const now = await sight(page);
		await page.mouse.click(...(await before(page, now[0] + 4, 5)));
		const stays = await sight(page);
		const many = await all();
		await expect.poll(all, { timeout: 15_000 }).toBeGreaterThan(many + 3);
		expect((await sight(page))[0]).toBe(stays[0]);
		await text(page).hover();
		await page.mouse.wheel(0, 9999);
		await expect.poll(last).toBeGreaterThan(stays[1]);
		// Nor does what the keys lead to, while there is room for it.
		await text(page).focus();
		const mac = process.platform === "darwin";
		await keys(page, mac ? "Meta+ArrowDown" : "Control+End");
		await expect(button(page, "To the end")).toHaveCount(0);
		await keys(page, "ArrowUp", "ArrowUp", "ArrowUp");
		await expect(button(page, "To the end")).toBeVisible();
		const held = await sight(page);
		const then = await all();
		await expect.poll(all, { timeout: 15_000 }).toBeGreaterThan(then + 3);
		expect((await sight(page))[0]).toBe(held[0]);
		// What was written last is there as soon as nobody writes any more.
		const ends = await page.evaluate(() => {
			window.textDev?.ends?.();
			return window.textDev?.added ?? 0;
		});
		// On a slow machine a look rests for longer, but nobody waits as long as for a file that is not written.
		await expect.poll(all, { timeout: 9000 }).toBe(LOG.count + ends);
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
		await expect(field(page)).toBeFocused();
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
