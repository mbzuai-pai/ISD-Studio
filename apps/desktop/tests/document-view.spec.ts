// The document viewer on its development page (docs/design/design-system.md, section 6, "Viewers").
import { expect, type Locator, type Page, test } from "@playwright/test";
import { markdown } from "../src/design-system/markdown";
import {
	changesIn,
	nearAt,
	newIn,
	nowAt,
	wordsIn,
} from "../src/viewers/document/changed";
import { DOCUMENTS } from "../src/viewers/document/dev/made";
import {
	headingsOf,
	isDocument,
	outlineOf,
	partsOf,
	pathOf,
	readable,
	stillThere,
} from "../src/viewers/document/reading";
import { DEV } from "./components-page";

test.use({
	baseURL: DEV,
	viewport: { width: 900, height: 500 },
	permissions: ["clipboard-read", "clipboard-write"],
});

const view = (page: Page) => page.locator("[data-slot=document]");
const field = (page: Page) => page.getByRole("textbox");
const spoken = (page: Page) => page.locator("[data-slot=announcer]");
const button = (page: Page, name: string | RegExp) =>
	page.getByRole("button", { name, exact: true });
const count = (page: Page, text: string) =>
	expect(field(page).locator("..")).toContainText(text);
const scrolled = (page: Page) => view(page).evaluate((at) => at.scrollTop);
/** What is marked, and the words of the one that somebody is on. */
const marked = (page: Page) =>
	page.evaluate(() => {
		const words = (name: string) =>
			[...(CSS.highlights.get(name) ?? [])].map(String);
		return { all: words("document-found"), on: words("document-on") };
	});
const keys = async (page: Page, ...all: string[]) => {
	for (const key of all) await page.keyboard.press(key);
};
/** The same in every test: with Ctrl elsewhere, and ⌘ on a Mac. */
const MOD = "ControlOrMeta";
const clipboard = (page: Page, type: string) =>
	page.evaluate(async (type) => {
		const [item] = await navigator.clipboard.read();
		return (await item.getType(type)).text();
	}, type);
/** Writes other words in the place of some, and comes back to the window. */
const writes = (page: Page, words: string, others: string) =>
	page.evaluate(
		([words, others]) => {
			window.documentDev?.(words, others);
			window.dispatchEvent(new Event("focus"));
		},
		[words, others],
	);
async function opens(page: Page, query = "") {
	await page.goto(`/?document${query}`);
	await expect(view(page)).toBeVisible({ timeout: 30_000 });
	await page.evaluate(() => document.fonts.ready);
}

test.describe("what is read of it", () => {
	test.use({ baseURL: undefined });
	test("its name says that it is one", () => {
		for (const name of ["report.md", "a/Notes.MARKDOWN", "fit.qmd", "x.Rmd"])
			expect(isDocument(name), name).toBe(true);
		for (const name of ["md", "report.md.txt", "train.log", "amd"])
			expect(isDocument(name), name).toBe(false);
	});

	test("what a program is told of it is code over it, and a rule stays one", () => {
		const front = "---\ntitle: A\nn: 1\n---\n\n# A";
		expect(readable(front).text).toBe("```yaml\ntitle: A\nn: 1\n```\n\n# A");
		expect(readable("---\ntitle: A\n...\nText").text).toBe(
			"```yaml\ntitle: A\n```\nText",
		);
		for (const text of [
			"---\n\nWords\n\n---\n",
			"---\ntitle: A, and no end",
			"Words\n---\ntitle: A\n---",
			"----\ntitle: A\n---",
			"",
		])
			expect(readable(text).hasFront, text).toBe(false);
	});

	test("each block begins in its line of the file", () => {
		const text = "# A\n\nOne\ntwo\n\n\n```\nx\n\ny\n```\n- a\n- b\n\nEnd";
		const lines = text.split("\n");
		const begins = partsOf(text).map(({ begins }) => begins);
		const blocks = markdown(text);
		expect(begins).toHaveLength(blocks.length);
		const firsts = begins.map(
			(line) => lines.slice(line).find((one) => one.trim()) ?? "",
		);
		expect(firsts).toEqual(["# A", "One", "```", "- a", "End"]);
		// Also where the front of it became code.
		const { count, line } = DOCUMENTS.report;
		const report = Array.from({ length: count }, (_, at) => line(at));
		const { text: shown } = readable(report.join("\n"));
		expect(shown.split("\n")).toHaveLength(count);
		const at = markdown(shown).findIndex(
			(block) => block.kind === "heading" && block.level === 3,
		);
		expect(report[partsOf(shown)[at].begins]).toMatch(/^(### In long loops)?$/);
	});

	test("where a text has changed, what somebody had before them is found again", () => {
		const parts = (...texts: string[]) => texts.map((text) => ({ text }));
		const newer = parts("# A", "new", "one", "two", "one", "", "three");
		expect(stillThere(newer, 1, ["one", "two"])).toEqual({ at: 2, nth: 0 });
		// What they read is gone: the next one that is there.
		expect(stillThere(newer, 2, ["gone", "", "three"])).toEqual({
			at: 6,
			nth: 2,
		});
		// The nearer one of two.
		expect(stillThere(newer, 4, ["one"])).toEqual({ at: 4, nth: 0 });
		expect(stillThere(newer, 3, ["gone", "away"])).toBeUndefined();
		expect(stillThere([], 0, ["one"])).toBeUndefined();
	});

	test("a picture has a path, unless it lies on no disk of this computer", () => {
		for (const [address, path] of [
			["figures/a.png", "figures/a.png"],
			["./a%20b.png?raw=true#x", "./a b.png"],
			["../GC_50%.png", "../GC_50%.png"],
			["/data/p/%C3%A9.svg", "/data/p/é.svg"],
			["file:///data/a.png", "/data/a.png"],
			["file://localhost/data/a.png", "/data/a.png"],
			["C:\\plots\\a.png", "C:\\plots\\a.png"],
			["https://example.org/a.png", undefined],
			["//example.org/a.png", undefined],
			["file://server/share/a.png", undefined],
			["data:image/png;base64,AAAA", undefined],
			["isd:///file/a.png", undefined],
			["#a", undefined],
			["", undefined],
		] as const)
			expect(pathOf(address), address).toBe(path);
	});

	test("headings have the names that a link has for them on GitHub", () => {
		const names = headingsOf(
			markdown(
				"# Results & data\n\nText\n\n## What to look at?\n## Results & data\n## *ΔG* in `kcal_mol`\n> ## Inside",
			),
		);
		expect([...names]).toEqual([
			["results--data", 0],
			["what-to-look-at", 2],
			["results--data-1", 3],
			["δg-in-kcal_mol", 4],
		]);
	});

	test("the list of headings tells how far in each stands, and leaves the deepest out where they are many", () => {
		const text =
			"# A <!-- for an agent --> `b`\n\n#### C\n\nText\n\n## D\n\n### E\n\n#\n\n> # Inside\n\n# F";
		const all = (most: number) =>
			outlineOf(markdown(text), most).map(
				({ at, words, depth }) => `${at} ${"-".repeat(depth)}${words}`,
			);
		// "####" right under "#" stands one further in, as it is read.
		expect(all(9)).toEqual(["0 A b", "1 -C", "3 -D", "4 --E", "7 F"]);
		expect(all(4)).toEqual(["0 A b", "3 -D", "4 --E", "7 F"]);
		expect(all(3)).toEqual(["0 A b", "3 -D", "7 F"]);
		// Those that stand under nothing are always there.
		expect(all(1)).toEqual(["0 A b", "7 F"]);
		expect(outlineOf(markdown("Text"), 9)).toEqual([]);
	});
});

test("a report is a page with its headings, lists, tables and code", async ({
	page,
}) => {
	await opens(page);
	const one = view(page);
	await expect(one.getByRole("heading", { level: 2 })).toHaveText(
		"SHAPE and the prediction",
	);
	await expect(one.getByRole("heading", { level: 3 })).toHaveText([
		"Results",
		"What to look at",
		"How it was done",
	]);
	await expect(one.getByRole("table")).toContainText("riboswitch");
	await expect(one.getByText("title: SHAPE")).toBeVisible();
	// It is no wider than one reads well, and stands in the middle.
	await page.setViewportSize({ width: 1500, height: 500 });
	const text = await one.locator("p").first().boundingBox();
	const area = await one.boundingBox();
	expect(text?.width).toBeLessThan(700);
	const middle = (box: typeof text) => (box?.x ?? 0) + (box?.width ?? 0) / 2;
	expect(Math.abs(middle(text) - middle(area))).toBeLessThan(10);
	// Nothing of it goes over the edge of a narrow pane.
	await page.setViewportSize({ width: 340, height: 500 });
	expect(
		await one.evaluate((at) => at.scrollWidth - at.clientWidth),
	).toBeLessThanOrEqual(0);
});

test.describe("what is new in it", () => {
	test.use({ baseURL: undefined });
	const all = (text: string) => wordsIn(text).map(({ word }) => word);
	const news = (was: string, now: string) =>
		newIn(all(was), all(now)).spans.map(([from, to]) =>
			all(now)
				.slice(from, to + 1)
				.join(" "),
		);
	const gaps = (was: string, now: string) => newIn(all(was), all(now)).gaps;
	test("is told by its words", () => {
		expect(news("a b c", "a b c")).toEqual([]);
		expect(news("the mean is 0.71 now", "the mean is 0.74 now")).toEqual([
			"0.74",
		]);
		expect(news("a b c d e f", "a x c d y z f")).toEqual(["x", "y z"]);
		expect(news("", "a b")).toEqual(["a b"]);
		// Where some are gone nothing is new, and the place is told.
		expect(news("a b c d", "a d")).toEqual([]);
		expect(gaps("a b c d", "a d")).toEqual([1]);
		expect(gaps("a b c", "b c")).toEqual([0]);
		expect(gaps("a b c", "a b")).toEqual([2]);
		expect(gaps("a b", "")).toEqual([0]);
		expect(gaps("the mean is 0.71 now", "the mean is 0.74 now")).toEqual([]);
	});

	test("and is between what is the same in both", () => {
		expect(changesIn([..."abcdef"], [..."abXdYYf"])).toEqual([
			{ was: [2, 3], now: [2, 3] },
			{ was: [4, 5], now: [4, 6] },
		]);
		expect(changesIn([..."aab"], [..."ab"])).toEqual([
			{ was: [1, 2], now: [1, 1] },
		]);
		const changes = changesIn([..."abcdef"], [..."xabXXdY"]);
		const all = [0, 1, 2, 3, 4, 5];
		expect(all.map((at) => nowAt(changes, at))).toEqual([
			1,
			2,
			undefined,
			5,
			undefined,
			undefined,
		]);
		expect(all.map((at) => nearAt(changes, at))).toEqual([1, 2, 3, 5, 6, 6]);
		expect(nowAt([], 3)).toBe(3);
		// Of very much that is other than it was nobody goes through each step.
		const [was, now] = [0, 1].map((n) =>
			Array.from({ length: 200_000 }, (_, i) => `${n} ${i}`),
		);
		const begun = performance.now();
		expect(changesIn(["a", ...was, "z"], ["a", ...now, "z"])).toEqual([
			{ was: [1, 200_001], now: [1, 200_001] },
		]);
		expect(performance.now() - begun).toBeLessThan(500);
	});
});

test("a link to a heading leads there, and the keys go on from it", async ({
	page,
}) => {
	await opens(page);
	await view(page).getByRole("button", { name: "How it was done" }).click();
	const heading = view(page).getByRole("heading", { name: "How it was done" });
	await expect(heading).toBeFocused();
	await expect(heading).toBeInViewport();
	const top = async () =>
		((await heading.boundingBox())?.y ?? 0) -
		((await view(page).boundingBox())?.y ?? 0);
	// A picture that comes meanwhile is made up for before anything is painted, and a look can come sooner.
	await expect.poll(top).toBeLessThan(40);
	// The file's own name says where any other one leads, and that no agent said so.
	const file = view(page).getByRole("button", { name: "data/shape.tsv" });
	await file.click();
	const popup = page.getByRole("dialog");
	await expect(popup).toContainText("File");
	await expect(popup).not.toContainText("agent");
});

test("a link to a heading that is not there says so, and the address of a place is said once", async ({
	page,
}) => {
	await opens(page);
	await writes(page, "(#results)", "(#nowhere)");
	const link = view(page).getByRole("button", { name: "Results" });
	const popup = page.getByRole("dialog");
	await expect(async () => {
		await link.click();
		await expect(popup).toContainText("No heading has this name", {
			timeout: 300,
		});
	}).toPass();
	await expect(popup).not.toContainText("File");
	await keys(page, "Escape");
	await view(page).getByRole("button", { name: "Rfam 14.10" }).click();
	await expect(popup).toContainText("https://rfam.org");
	await expect(popup).not.toContainText("Leads to");
});

test("what scientists write in such files is there, and nothing of it is lost", async ({
	page,
}) => {
	await opens(page, "=written");
	const at = view(page);
	// A formula keeps each of its letters.
	const all = Array.from({ length: DOCUMENTS.written.count }, (_, n) =>
		DOCUMENTS.written.line(n),
	).join("\n");
	const [, inLine] = /\$(r_i[^$]*)\$/.exec(all) ?? [];
	const [, apart] = /\n\$\$\n([^$]*)\n\$\$/.exec(all) ?? [];
	await expect(at.locator("code.prose-math")).toHaveText(["i", inLine]);
	await expect(at.locator("div.prose-math")).toHaveText(apart);
	await expect(at).toContainText("A run costs $5 to $10, and $HOME/data holds");
	await expect(at).toContainText("2 × 106 reads at 10 mM Mg2+");
	// A pattern is no note, and brackets are brackets.
	await expect(at).toContainText("before any of [^ACGU], and");
	await expect(at).toContainText("as [1] has it");
	// Underlined headings are headings, and a comment in one is no part of its name.
	const second = at.getByRole("heading", { name: /^What is left out/ });
	await expect(second).toHaveAttribute("data-level", "2");
	await expect(at).toContainText("<!-- Drawn by notebook 4.");
	await expect(at).not.toContainText("<details>");
	await expect(at).not.toContainText("[patro]");
	await expect(at.getByRole("button", { name: "the paper" })).toBeVisible();
	await expect(at.locator("[data-slot=document-caption]").first()).toHaveText(
		"Reactivity by group",
	);
	await at.getByRole("button", { name: "What is left out" }).click();
	await expect(second).toBeFocused();
	// What other programs are told in braces is not shown, and a name given there is led to.
	await expect(at).not.toContainText("fig-loss");
	await expect(at).not.toContainText("sec-methods");
	await expect(at).not.toContainText("<h2");
	await expect(at).toContainText(
		"<!-- The next table is for the supplement. -->",
	);
	await at.getByRole("button", { name: "Methods", exact: true }).click();
	await expect(at.getByRole("heading", { name: "The methods" })).toBeFocused();
	// The sign of a note leads to it, and back. It can be pressed, and its line is as high as the others.
	const sign = at.getByRole("button", { name: "Note rates", exact: true });
	expect((await sign.boundingBox())?.height).toBeGreaterThan(20);
	expect(
		await sign.evaluate((button) => {
			const paragraph = button.closest("p") as HTMLElement;
			const line = Number.parseFloat(getComputedStyle(paragraph).lineHeight);
			const lines = paragraph.getBoundingClientRect().height / line;
			return Math.abs(lines - Math.round(lines));
		}),
		// The letters of code stand a little higher on some systems: less than a pixel, where a sign that takes room takes five.
	).toBeLessThan(0.08);
	await sign.click();
	const note = at.locator(".prose-note").first();
	await expect(note).toBeFocused();
	await expect(note).toBeInViewport();
	await expect(button(page, "Back to where you were")).toBeVisible();
});

test("a character that is not seen stands as its number in all that a file says in a way of its own", async ({
	page,
}) => {
	await opens(page, "=short");
	// It turns round the letters that follow it.
	const turns = "\u202e";
	await writes(
		page,
		"",
		[
			`<!-- a comment ${turns} -->`,
			"",
			`A note[^no${turns}te], a pattern [^AC${turns}GU] and $x${turns}y$ in a line.`,
			"",
			`[^no${turns}te]: What the note says.`,
			"",
			"$$",
			`a${turns}b`,
			"$$",
		].join("\n"),
	);
	const at = view(page);
	const framed = "[data-slot=hidden-character]";
	for (const place of [
		".prose-comment",
		"sup[data-note]",
		".prose-note-name",
		"code.prose-math",
		"div.prose-math",
	])
		await expect(at.locator(`${place} ${framed}`), place).toHaveText("U+202E");
	// The pattern, which is no note, has the sixth.
	await expect(at.locator(framed)).toHaveCount(6);
	await expect(at).toContainText("[^ACU+202EGU]");
});

test("a block of code says its file, and a table without names of its columns has no row of them", async ({
	page,
}) => {
	await opens(page, "=short");
	await writes(
		page,
		"",
		[
			'```python title="run.py"',
			"print(1)",
			"```",
			"",
			"<table>",
			"<tr><td>a</td><td>b</td></tr>",
			"<tr><td>c</td><td>d</td></tr>",
			"</table>",
		].join("\n"),
	);
	const at = view(page);
	await expect(at).toContainText("python · run.py");
	await expect(at.locator("table tbody tr")).toHaveCount(2);
	await expect(at.locator("table thead")).toHaveCount(0);
});

test("no words stand directly in a button, where WebKit would not mark what is found", async ({
	page,
}) => {
	for (const name of ["written", "report", "pictures"]) {
		await opens(page, `=${name}`);
		const bare = await view(page)
			.locator("button")
			.evaluateAll((all) =>
				all
					.filter((one) =>
						[...one.childNodes].some(
							(node) => node.nodeType === Node.TEXT_NODE && node.textContent,
						),
					)
					.map((one) => one.textContent),
			);
		expect(bare, name).toEqual([]);
	}
});

test("a table takes the room beside the words before it has to scroll", async ({
	page,
}) => {
	await opens(page, "=written");
	const table = view(page).locator(".prose-table");
	const wide = table.locator(".prose-wide");
	const words = view(page).locator("p").nth(2);
	const sides = async (of: Locator) => {
		const { x, width } = (await of.boundingBox()) ?? { x: 0, width: 0 };
		return { left: Math.round(x), right: Math.round(x + width) };
	};
	await page.setViewportSize({ width: 1040, height: 800 });
	await expect(wide).not.toHaveAttribute("data-more");
	const text = await sides(words);
	const all = await sides(table);
	expect(all.left).toBe(text.left);
	expect(all.right).toBeGreaterThan(text.right + 20);
	expect(all.right).toBeLessThan((await sides(view(page))).right - 20);
	// Without that room it scrolls, as wide as the words are.
	await page.setViewportSize({ width: 760, height: 800 });
	await expect(wide).toHaveAttribute("data-more", "right");
	expect(await sides(table)).toEqual(await sides(words));
	// One that needs less is no wider than they are, whatever there is beside it.
	await page.setViewportSize({ width: 1400, height: 800 });
	await opens(page);
	const small = view(page).locator(".prose-table").first();
	expect(await sides(small)).toEqual(
		await sides(view(page).locator("p").first()),
	);
});

test.describe("the list of its headings", () => {
	const opens = (page: Page) =>
		page.getByRole("button", { name: "Headings" }).click();
	const row = (page: Page, name: string | RegExp) =>
		page.getByRole("menuitemradio", { name });
	const atTop = (page: Page, words: RegExp) =>
		expect
			.poll(() =>
				view(page)
					.locator("[data-level]", { hasText: words })
					.evaluate(
						(at) =>
							at.getBoundingClientRect().top -
							(at.closest("[data-slot=document]")?.getBoundingClientRect()
								.top ?? 0),
					),
			)
			.toBeLessThan(24);

	test("says where somebody is, and leads to each with a way back", async ({
		page,
	}) => {
		await page.goto("/?document=long");
		await expect(view(page)).toContainText("Week 3");
		await opens(page);
		await expect(row(page, "Notes of a year")).toBeChecked();
		// How far in it stands is seen, and said.
		await expect(row(page, /^Week 2, level 2$/)).toBeVisible();
		await row(page, "Week 7, level 2").click();
		await atTop(page, /^Week 7$/);
		await expect(
			view(page).locator("[data-level]", { hasText: /^Week 7$/ }),
		).toBeFocused();
		// A little further on it is the same one, and further up the one before.
		const scrolls = (by: number) =>
			view(page).evaluate((at, by) => {
				at.scrollTop += by;
			}, by);
		await scrolls(60);
		await opens(page);
		await expect(row(page, /^Week 7,/)).toBeChecked();
		await expect(row(page, /^Week 7,/)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("menu")).toHaveCount(0);
		await scrolls(-140);
		await opens(page);
		await expect(row(page, /^Week 6,/)).toBeChecked();
		await page.keyboard.press("Escape");
		await page.getByRole("button", { name: "Back to where you were" }).click();
		await expect
			.poll(() => view(page).evaluate((at) => at.scrollTop))
			.toBeLessThan(2);
	});

	test("also to the last ones, which cannot come to the head of the view", async ({
		page,
	}) => {
		await page.goto("/?document=report");
		await expect(view(page)).toContainText("What to look at");
		await writes(page, "", "# A\n\nWords.\n\n## B\n\nWords.\n\n## C\n\nWords.");
		await expect(view(page).locator("[data-level]")).toHaveText([
			"A",
			"B",
			"C",
		]);
		await opens(page);
		await expect(row(page, "A")).toBeChecked();
		await row(page, /^C/).click();
		await opens(page);
		await expect(row(page, /^C/)).toBeChecked();
	});

	test("is there only where there is more than one", async ({ page }) => {
		await page.goto("/?document=report");
		const button = page.getByRole("button", { name: "Headings" });
		await expect(button).toBeVisible();
		await writes(page, "", "# Only one\n\nWords of it.");
		await expect(view(page)).toContainText("Words of it");
		await expect(button).toHaveCount(0);
	});

	test("keeps its own keys", async ({ page }) => {
		await page.goto("/?document=report");
		await view(page)
			.getByText("riboswitch", { exact: true })
			.first()
			.dblclick();
		const marked = () => page.evaluate(() => String(getSelection()).trim());
		expect(await marked()).toBe("riboswitch");
		await page.getByRole("button", { name: "Headings" }).press("Enter");
		// Nobody is under a heading yet: what a program is told stands over the first.
		await expect(
			page.locator("[role=menuitemradio][aria-checked=true]"),
		).toHaveCount(0);
		await expect(row(page, "SHAPE and the prediction")).toBeFocused();
		await page.keyboard.press("w");
		await expect(row(page, /^What to look at/)).toBeFocused();
		// Nothing is looked for behind it.
		await page.keyboard.press("ControlOrMeta+f");
		await expect(row(page, /^What to look at/)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("menu")).toHaveCount(0);
		await expect(page.getByRole("button", { name: "Headings" })).toBeFocused();
		await expect(field(page)).toHaveValue("");
		expect(await marked()).toBe("riboswitch");
	});
});

test.describe("the way back", () => {
	const back = (page: Page) => button(page, "Back to where you were");
	test("is there after a link, until somebody is where they were", async ({
		page,
	}) => {
		await opens(page);
		await expect(back(page)).toHaveCount(0);
		await view(page).evaluate((at) => {
			at.scrollTop = 30;
		});
		const link = view(page).getByRole("button", { name: "How it was done" });
		await link.click();
		await expect(back(page)).toBeVisible();
		await back(page).click();
		await expect(back(page)).toHaveCount(0);
		expect(await scrolled(page)).toBe(30);
		// Where they pressed is where they go on.
		await expect(link).toBeFocused();
		await link.click();
		await expect(back(page)).toBeVisible();
		await keys(page, "Alt+ArrowLeft");
		await expect.poll(() => scrolled(page)).toBe(30);
		// Who goes back by themselves needs no way.
		await link.click();
		await expect(back(page)).toBeVisible();
		await view(page).hover();
		await page.mouse.wheel(0, -5000);
		await expect(back(page)).toHaveCount(0);
		await page.mouse.wheel(0, 5000);
		await expect.poll(() => scrolled(page)).toBeGreaterThan(300);
		await expect(back(page)).toHaveCount(0);
	});

	test("is there for who went on to what they found, and not for who only looked", async ({
		page,
	}) => {
		await opens(page, "=long");
		await view(page).evaluate((at) => {
			at.scrollTop = 3000;
		});
		await field(page).fill("repeated");
		await count(page, "/24");
		const first = await scrolled(page);
		expect(first).toBeGreaterThan(3300);
		await expect(back(page)).toHaveCount(0);
		await keys(page, "Escape");
		await expect.poll(() => scrolled(page)).toBe(3000);
		await expect(back(page)).toHaveCount(0);
		// All the way round, by the place where they began.
		await view(page).evaluate((at, top) => {
			at.scrollTop = top;
		}, first);
		await field(page).fill("repeated");
		await count(page, "/24");
		expect(await scrolled(page)).toBe(first);
		await keys(page, "Enter");
		await expect(back(page)).toBeVisible();
		for (let i = 0; i < 23; i++) await keys(page, "Enter");
		await expect(back(page)).toHaveCount(0);
		await keys(page, "Enter", "Enter", "Escape");
		await expect(field(page)).toHaveValue("");
		await expect(back(page)).toBeVisible();
		expect(await scrolled(page)).toBeGreaterThan(first + 600);
		await keys(page, `${MOD}+[`);
		await expect.poll(() => scrolled(page)).toBe(first);
		await expect(back(page)).toHaveCount(0);
	});

	test("is the same place after the file has changed", async ({ page }) => {
		await opens(page, "=long");
		const week = view(page).getByRole("heading", { name: "Week 20" });
		await week.evaluate((at) => at.scrollIntoView());
		const was = (await week.boundingBox())?.y;
		await field(page).fill("RNA-099");
		await count(page, "1/1");
		await keys(page, "Enter", "Escape");
		await expect(back(page)).toBeVisible();
		await writes(page, "## Week 3\n", "## Anew\n\nMore.\n\n## Week 3\n");
		await expect(
			view(page).getByRole("heading", { name: "Anew" }),
		).toBeAttached();
		await back(page).click();
		await expect
			.poll(async () => Math.round((await week.boundingBox())?.y ?? -1))
			.toBe(Math.round(was ?? 0));
	});
});

test.describe("finding in it", () => {
	test("goes over what is bold, and not from one paragraph into the next", async ({
		page,
	}) => {
		await opens(page);
		await field(page).fill("trained on 11,208 records and");
		await count(page, "1/1");
		expect(await marked(page)).toEqual({
			all: [],
			on: ["trained on 11,208 records and"],
		});
		// It ends where the bold words do, and not at the beginning of the next.
		await field(page).fill("11,208 records");
		await count(page, "1/1");
		const until = () =>
			page.evaluate(() => {
				const [range] = CSS.highlights.get("document-on") ?? [];
				const { endContainer, endOffset } = range as Range;
				return [(endContainer as Text).data, endOffset];
			});
		await expect.poll(until).toEqual(["11,208 records", 14]);
		for (const words of ["do not. Results", "do not.Results"]) {
			await field(page).fill(words);
			await count(page, "None");
			await expect(spoken(page)).toContainText(`Nothing has ${words}`);
		}
		// What Studio wrote there is no part of it.
		await field(page).fill("python");
		await count(page, "1/1");
	});

	test("leads from one to the next and round, and back where nobody went on", async ({
		page,
	}) => {
		await opens(page);
		await view(page).hover();
		await page.mouse.wheel(0, 300);
		await expect.poll(() => scrolled(page)).toBe(300);
		await field(page).fill("LOOP");
		await count(page, "/6");
		const on = async () => (await marked(page)).on;
		expect((await marked(page)).all).toHaveLength(5);
		expect(await on()).toHaveLength(1);
		await field(page).fill("SciPy");
		await count(page, "1/1");
		await expect.poll(() => scrolled(page)).toBeGreaterThan(500);
		await keys(page, "Escape");
		await expect.poll(() => scrolled(page)).toBe(300);
		expect(await marked(page)).toEqual({ all: [], on: [] });
		await field(page).fill("loop");
		await count(page, "/6");
		const first = Number(
			/(\d)\/6/.exec(
				(await field(page).locator("..").textContent()) ?? "",
			)?.[1],
		);
		const next = (by: number) => ((first - 1 + by + 6) % 6) + 1;
		await keys(page, "Enter");
		await count(page, `${next(1)}/6`);
		await keys(page, "Shift+Enter", "Shift+Enter");
		await count(page, `${next(-1)}/6`);
		for (let i = 0; i < 6; i++) await button(page, "Next").click();
		await count(page, `${next(-1)}/6`);
		await expect(field(page)).toBeFocused();
		await expect(spoken(page)).toContainText(`${next(-1)} of 6: `);
		const at = await scrolled(page);
		await button(page, "Clear").click();
		await expect(field(page)).toHaveValue("");
		expect(await scrolled(page)).toBe(at);
	});

	test("brings into sight what stands far to the right in code", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 480, height: 500 });
		await opens(page);
		await field(page).fill("logs/align.log");
		await count(page, "1/1");
		const inSight = () =>
			page.evaluate(() => {
				const [place] = CSS.highlights.get("document-on") ?? [];
				const wide = (place as Range).startContainer.parentElement?.closest(
					".prose-wide",
				);
				const [a, b] = [
					(place as Range).getBoundingClientRect(),
					wide?.getBoundingClientRect(),
				];
				return b !== undefined && a.left >= b.left && a.right <= b.right;
			});
		await expect.poll(inSight).toBe(true);
	});

	test("a hyphen finds each dash", async ({ page }) => {
		await opens(page);
		await field(page).fill("0.52-0.80");
		await count(page, "1/1");
		expect((await marked(page)).on).toEqual(["0.52–0.80"]);
	});

	test("where nothing has it there is nowhere to go", async ({ page }) => {
		await opens(page);
		await field(page).fill("nowhere");
		await count(page, "None");
		await expect(button(page, "Next")).toBeDisabled();
		await expect(button(page, "Previous")).toBeDisabled();
		await field(page).fill("loop");
		await count(page, "1/");
		await expect(button(page, "Next")).toBeEnabled();
	});

	test("Tab goes to the first thing to press where all is marked, and Escape lets go of it", async ({
		page,
	}) => {
		await opens(page);
		await view(page).focus();
		await keys(page, `${MOD}+a`);
		const marked = () => page.evaluate(() => String(getSelection()).length);
		expect(await marked()).toBeGreaterThan(500);
		await keys(page, "Tab");
		await expect(
			view(page).getByRole("button", { name: "Results" }),
		).toBeFocused();
		await keys(page, "Escape");
		expect(await marked()).toBe(0);
	});

	test("Tab goes on from what somebody is on, and out behind the last one", async ({
		page,
	}) => {
		await opens(page);
		await field(page).fill("concentrations");
		await count(page, "1/1");
		await keys(page, "Enter", "ArrowDown");
		await expect(view(page)).toBeFocused();
		await keys(page, "Tab");
		await expect(
			view(page).getByRole("button", { name: "data/shape.tsv" }),
		).toBeFocused();
		// From what they pressed on, where that was later.
		await view(page).getByText("Loops of more than").click();
		await keys(page, "Tab");
		await expect(
			view(page).getByRole("button", { name: "Wrap lines" }).first(),
		).toBeFocused();
		// And from what they found, where that was later.
		await view(page).getByText("Free energies are in").click();
		await field(page).fill("total = ");
		await expect
			.poll(async () => (await marked(page)).on)
			.toEqual(["total = "]);
		await keys(page, "ArrowDown", "Tab");
		await expect(
			view(page).getByRole("button", { name: "data/shape.tsv" }),
		).toBeFocused();
		await field(page).fill("is a mean over");
		await expect
			.poll(async () => (await marked(page)).on)
			.toEqual(["is a mean over"]);
		await keys(page, "ArrowDown", "Tab");
		await expect(
			view(page).getByRole("button", { name: "Copy code" }).last(),
		).toBeFocused();
		await view(page).getByText("Written on 4 July").click();
		await keys(page, "Tab");
		expect(
			await view(page).evaluate((at) => at.contains(document.activeElement)),
		).toBe(false);
	});

	test("with the keys", async ({ page }) => {
		await opens(page);
		await view(page).focus();
		await keys(page, `${MOD}+f`);
		await expect(field(page)).toBeFocused();
		await page.keyboard.type("loop");
		await count(page, "1/6");
		await keys(page, "ArrowDown");
		await expect(view(page)).toBeFocused();
		await keys(page, "F3");
		await count(page, "2/6");
		await keys(page, `${MOD}+Shift+g`);
		await count(page, "1/6");
		await keys(page, "Escape");
		await expect(field(page)).toHaveValue("");
		await expect(view(page)).toBeFocused();
		const before = await scrolled(page);
		await keys(page, "PageDown");
		await expect.poll(() => scrolled(page)).toBeGreaterThan(before + 100);
	});
});

test.describe("copying", () => {
	test("all of it is its text, and a page for a letter", async ({ page }) => {
		await opens(page);
		await button(page, "Copy the document").click();
		await expect(button(page, "Copied")).toBeVisible();
		const { count, line } = DOCUMENTS.report;
		expect(await clipboard(page, "text/plain")).toBe(
			Array.from({ length: count }, (_, at) => line(at)).join("\n"),
		);
		const html = await clipboard(page, "text/html");
		// What a program is told of it is nothing for a letter, and neither is the name of a heading.
		expect(html).toMatch(/^(?:<meta[^>]*>)?<h2>SHAPE and the prediction<\/h2>/);
		expect(html).not.toContain("#");
		expect(html).toContain("<strong>1,402</strong>");
	});

	test("what is marked is taken along without Studio's colours and buttons", async ({
		page,
	}) => {
		await opens(page);
		await view(page).focus();
		await keys(page, `${MOD}+a`, `${MOD}+c`);
		const html = await clipboard(page, "text/html");
		expect(html).toContain("<table>");
		expect(html).toContain("<h1>SHAPE and the prediction</h1>");
		expect(html).toContain("data/shape.tsv");
		expect(html).not.toMatch(/class=|color|<button|<svg|data-|Not done/);
		const text = await clipboard(page, "text/plain");
		expect(text).toContain("The probe was trained on 11,208 records");
		expect(text).not.toContain("Copy");
	});

	test("the same in letters says what stands there", async ({ page }) => {
		await opens(page);
		await writes(
			page,
			"",
			[
				"In 2 × 10<sup>6</sup> reads[^1] with MgCl<sub>2</sub> and x<sup>k</sup>,",
				"on the 4<sup>th</sup> day.",
				"",
				"3. Thaw",
				"   - [x] Mix",
				"   - [ ] Spin",
				"5. Wait",
				"",
				"| Gene | ΔG | n |",
				"|:--|--:|--:|",
				"| SEPT2 | −0.52 | 01 | not used |",
				"| =A1 | 3 × 10<sup>−3</sup> | 1,402 |",
				"",
				"```",
				"a = 1",
				"",
				"  b = 2",
				"```",
				"",
				"[^1]: Both lanes.",
			].join("\n"),
		);
		await expect(view(page)).toContainText("Both lanes.");
		await view(page).focus();
		await keys(page, `${MOD}+a`, `${MOD}+c`);
		const table = [
			"Gene\tΔG\tn\t",
			"SEPT2\t-0.52\t01\tnot used",
			"'=A1\t3 × 10⁻³\t1,402",
		];
		expect(await clipboard(page, "text/plain")).toBe(
			[
				"In 2 × 10⁶ reads[1] with MgCl₂ and x^k, on the 4th day.",
				"",
				"3. Thaw",
				"  ☑ Mix",
				"  ☐ Spin",
				"5. Wait",
				"",
				...table.slice(0, 2),
				// It has a place for the column that it has nothing in.
				`${table[2]}\t`,
				"",
				"a = 1",
				"",
				"  b = 2",
				"",
				"[1] Both lanes.",
			].join("\n"),
		);
		const html = await clipboard(page, "text/html");
		expect(html).toContain("10<sup>6</sup> reads<sup>1</sup> with MgCl<sub>2");
		expect(html).toMatch(/<ol start="3"><li>.*<li value="5"><p>Wait/s);
		expect(html).toContain("<p>☑ Mix</p>");
		expect(html).toContain("<sup>1</sup> Both lanes.");
		// A spreadsheet takes a number for one, and what only looks like a day or a number as the words that it is.
		const cell = (words: string) =>
			new RegExp(`<td style="([^"]*)">${words}</td>`).exec(html)?.[1];
		expect(cell("-0\\.52")).not.toContain("mso");
		expect(cell("1,402")).not.toContain("mso");
		expect(cell("SEPT2")).toContain("mso-number-format:'\\@'");
		expect(cell("01")).toContain("mso-number-format:'\\@'");
		// The button says the same of its table.
		await button(page, "Copy table").click();
		await expect
			// It can be written at the moment when it is read.
			.poll(() => clipboard(page, "text/plain").catch(() => ""))
			.toBe(table.join("\n"));
	});

	test("a part of a table is a table, with its cells in their columns", async ({
		page,
	}) => {
		await opens(page);
		/** From one letter of a cell to one of another. */
		const takes = async (from: string, to: string) => {
			await view(page).evaluate(
				(at, [from, to]) => {
					const cell = (words: string) =>
						[...at.querySelectorAll("td, th, li, pre")].find((one) =>
							one.textContent?.includes(words),
						);
					const textOf = (one?: Element) => {
						const walks =
							one && document.createTreeWalker(one, NodeFilter.SHOW_TEXT);
						while (walks?.nextNode())
							if (walks.currentNode.textContent?.trim())
								return walks.currentNode;
						return undefined;
					};
					const [a, b] = [textOf(cell(from)), textOf(cell(to))];
					if (a && b)
						getSelection()?.setBaseAndExtent(
							a,
							0,
							b,
							b.textContent?.length ?? 0,
						);
					(at as HTMLElement).focus({ preventScroll: true });
				},
				[from, to],
			);
			await keys(page, `${MOD}+c`);
			return (await clipboard(page, "text/html")).replace(/^<meta[^>]*>/, "");
		};
		const rows = await takes("tRNA", "0.64");
		expect(rows).toMatch(/^<table><tbody><tr>/);
		const cells = (html: string) =>
			page.evaluate((html) => {
				const box = new DOMParser().parseFromString(html, "text/html");
				return [...box.querySelectorAll("tr")].map((row) =>
					[...row.cells].map((cell) => cell.textContent),
				);
			}, html);
		expect(await cells(rows)).toEqual([
			["tRNA", "212", "0.81", "0.78–0.84"],
			["riboswitch", "96", "0.64"],
		]);
		// Whoever begins in the second column has nothing in the first. A part of one row is that part.
		expect(await cells(await takes("212", "0.64"))).toEqual([
			["", "212", "0.81", "0.78–0.84"],
			["riboswitch", "96", "0.64"],
		]);
		expect(await cells(await takes("0.81", "0.78"))).toEqual([
			["0.81", "0.78–0.84"],
		]);
		expect(await takes("RNA-077", "RNA-4711")).toMatch(/^<ul>\s*<li>/);
		expect(await takes("def smooth", "def smooth")).toMatch(/^<pre>/);
	});
});

test.describe("a file that changes", () => {
	const week = (page: Page, n: number) =>
		view(page).getByRole("heading", { name: `Week ${n}`, exact: true });
	const placeOf = async (page: Page, n: number) =>
		Math.round((await week(page, n).boundingBox())?.y ?? -1);

	test("is shown as it is now, and somebody stays at what they read", async ({
		page,
	}) => {
		await opens(page, "=long");
		await week(page, 60).evaluate((at) => at.scrollIntoView());
		await view(page).evaluate((at) => {
			at.scrollTop -= 40;
		});
		const was = await placeOf(page, 60);
		await writes(
			page,
			"## Week 3\n",
			"## A new one\n\nMany words.\n\nAnd more.\n\n## Week 3\n",
		);
		await expect(
			view(page).getByRole("heading", { name: "A new one" }),
		).toBeAttached();
		expect(await placeOf(page, 60)).toBe(was);
		await expect(spoken(page)).toContainText("The document has changed");
		// What they read is not there any more, and what came after it is.
		await writes(page, "## Week 60\n", "");
		await expect(week(page, 60)).toHaveCount(0);
		expect(await placeOf(page, 61)).toBeLessThan(400);
		expect(await placeOf(page, 61)).toBeGreaterThan(was);
		// Who is at the beginning sees what was written there.
		await view(page).evaluate((at) => {
			at.scrollTop = 0;
		});
		await writes(page, "# Notes of a year", "First.\n\n# Notes of a year");
		await expect(view(page).getByText("First.")).toBeInViewport();
		// And all of it can have gone.
		await writes(page, "", "");
		await expect(view(page)).toContainText("The file is empty");
		await expect(spoken(page)).toContainText("The document is empty now");
		// Each sentence is read by itself, and not with all that were said before it.
		await expect(spoken(page)).toHaveAttribute("aria-atomic", "false");
		await writes(page, "", "# Anew");
		await expect(
			view(page).getByRole("heading", { name: "Anew" }),
		).toBeVisible();
	});

	test("what was looked for is found in it, and nobody is moved by that", async ({
		page,
	}) => {
		await opens(page, "=long");
		await field(page).fill("repeated");
		await count(page, "1/24");
		await keys(page, "Enter", "Enter");
		await count(page, "3/24");
		const at = await scrolled(page);
		await writes(page, "# Notes of a year", "# Notes of a year, repeated");
		await count(page, "/25");
		expect(Math.abs((await scrolled(page)) - at)).toBeLessThan(3);
		// The one where somebody is has its own mark.
		await expect
			.poll(async () => {
				const { all, on } = await marked(page);
				return [all.length, on.length];
			})
			.toEqual([24, 1]);
		await expect(field(page)).toBeFocused();
		await writes(page, "", "Nothing.");
		await count(page, "None");
	});

	test("who is on one of those that were found stays on it", async ({
		page,
	}) => {
		await opens(page, "=long");
		await field(page).fill("as planned");
		await keys(page, "Enter", "Enter", "Enter");
		await count(page, "3/96");
		const on = () =>
			page.evaluate(() => {
				const [it] = CSS.highlights.get("document-on") ?? [];
				return (it as Range | undefined)?.startContainer.parentElement?.closest(
					"ul",
				)?.textContent;
			});
		const was = await on();
		expect(was).toContain("plate");
		// Two more of them come before it, and a word in a paragraph far from it.
		await writes(
			page,
			"## Week 2\n",
			"All as planned, and as planned.\n\n## Week 2\n",
		);
		await count(page, "5/98");
		expect(await on()).toBe(was);
		await keys(page, "Enter");
		await count(page, "6/98");
		// And on the second of two in one paragraph.
		await view(page).evaluate((at) => {
			at.scrollTop = 0;
		});
		await field(page).fill("was");
		await count(page, "1/26");
		await keys(page, "Enter");
		await count(page, "2/26");
		await writes(page, "# Notes of", "It was so.\n\n# Notes of");
		await expect(view(page)).toContainText("It was so.");
		await count(page, "3/26");
	});

	test("what is new is marked until somebody has seen it", async ({ page }) => {
		const news = () =>
			page.evaluate(() =>
				[...(CSS.highlights.get("document-new") ?? [])].map(String),
			);
		await page.clock.install();
		await opens(page, "=long");
		expect(await news()).toEqual([]);
		await writes(page, "RNA-002 was measured again", "RNA-002 was lost again");
		await expect.poll(news).toEqual(["lost"]);
		// It can come while it is far from what they read.
		await writes(page, "RNA-110 was", "RNA-110 and RNA-111 were");
		await expect.poll(news).toEqual(["lost", "and RNA-111 were"]);
		await page.clock.runFor(5000);
		expect(await news()).toContain("lost");
		await page.clock.runFor(2000);
		await expect.poll(news).toEqual(["and RNA-111 were"]);
		await page.clock.runFor(60_000);
		expect(await news()).toEqual(["and RNA-111 were"]);
		await field(page).fill("RNA-111 were");
		await page.clock.runFor(200);
		await count(page, "1/1");
		// It has to be seen that it is in sight.
		await expect(async () => {
			await page.clock.runFor(3000);
			expect(await news()).toEqual([]);
		}).toPass();
		// Of another document nothing is new.
		await writes(
			page,
			"",
			Array.from({ length: 9 }, (_, i) => `Words ${i}.`).join("\n\n"),
		);
		await expect(view(page)).toContainText("Words 8.");
		expect(await news()).toEqual([]);
	});

	test("where words are gone the place is marked, and no word beside it is new", async ({
		page,
	}) => {
		const marks = () =>
			page.evaluate(() =>
				["new", "gone"].map((name) =>
					[...(CSS.highlights.get(`document-${name}`) ?? [])].map((one) => {
						const { startContainer: at, startOffset } = one as Range;
						const before = at.textContent?.slice(0, startOffset) ?? "";
						return [String(one), before.slice(-9)];
					}),
				),
			);
		await opens(page);
		// In the middle, at the end of a paragraph, and a row of a table.
		await writes(page, "that it had not seen", "that it had seen");
		await expect.poll(marks).toEqual([[], [[" ", "at it had"]]]);
		await writes(page, " Without that the riboswitches come to 0.58.", "");
		await writes(page, "| riboswitch | 96 | 0.64 | 0.55–0.71 |\n", "");
		await expect
			.poll(marks)
			.toEqual([
				[],
				expect.arrayContaining([
					[".", "computed"].map((one) => expect.stringContaining(one)),
					["4", expect.stringContaining("0.8")],
				]),
			]);
		// All of a paragraph: from behind the one before it.
		await writes(page, "", "One.\n\nTwo.\n\nThree.\n\nFour.");
		await expect(view(page)).toContainText("Two.");
		await writes(page, "Two.\n\n", "");
		await expect.poll(marks).toEqual([[], [[".", "One"]]]);
	});

	test("what has changed out of sight can be gone to, each of it once", async ({
		page,
	}) => {
		await opens(page, "=long");
		await expect(button(page, /^Changed/)).toHaveCount(0);
		await week(page, 60).evaluate((at) => at.scrollIntoView());
		const was = await scrolled(page);
		await writes(page, "RNA-002 was measured again", "RNA-002 was lost again");
		await writes(page, "RNA-004 was measured again", "RNA-004 was lost again");
		await writes(page, "RNA-110 was", "RNA-110 and RNA-111 were");
		// The nearest first, above before below.
		await button(page, "Changed above").click();
		await expect(view(page).getByText("RNA-004 was lost")).toBeInViewport();
		await button(page, "Changed above").click();
		await expect(view(page).getByText("RNA-002 was lost")).toBeInViewport();
		await button(page, "Changed below").click();
		await expect(view(page).getByText("and RNA-111 were")).toBeInViewport();
		await expect(button(page, /^Changed/)).toHaveCount(0);
		await button(page, "Back to where you were").click();
		expect(await scrolled(page)).toBe(was);
		// Who has gone by is not led there.
		await writes(page, "RNA-118 was", "RNA-118 and others were");
		await expect(button(page, "Changed below")).toBeVisible();
		await view(page)
			.getByText("RNA-118 and others")
			.evaluate((at) => at.scrollIntoView({ block: "center" }));
		await expect(button(page, /^Changed/)).toHaveCount(0);
		await page.waitForTimeout(1200);
		await view(page).evaluate((at) => {
			at.scrollTop = 0;
		});
		await page.waitForTimeout(200);
		await expect(button(page, /^Changed/)).toHaveCount(0);
	});

	test("one that was too long and is not any more is a page again", async ({
		page,
	}) => {
		await opens(page, "=long");
		await week(page, 60).evaluate((at) => at.scrollIntoView());
		await writes(
			page,
			"# Notes",
			["x".repeat(200)]
				.concat(Array(2500).fill("x".repeat(200)), "# Notes")
				.join("\n"),
		);
		await expect(
			page.locator("main").getByText("It is too long to be"),
		).toBeVisible();
		await expect(spoken(page)).toContainText("It is too long to be");
		await expect(view(page)).toHaveCount(0);
		await writes(page, "", "# Short\n\nIt is a page.");
		await expect(
			view(page).getByRole("heading", { name: "Short" }),
		).toBeVisible();
		await expect(page.locator("main")).not.toContainText("It is too long");
	});

	test("what somebody has marked stays marked, and the keys stay in the document", async ({
		page,
	}) => {
		await opens(page);
		const now = () => page.evaluate(() => String(getSelection()));
		await view(page)
			.getByText("Loops of more than")
			.evaluate((at) => {
				const [text] = at.childNodes;
				const words =
					text.nodeType === Node.TEXT_NODE ? text : text.childNodes[0];
				// From its end to its beginning, and who goes on with Shift goes on there.
				getSelection()?.setBaseAndExtent(words, 27, words, 9);
			});
		const was = await now();
		expect(was).toHaveLength(18);
		await view(page)
			.getByRole("button", { name: "Results" })
			.evaluate((at) => (at as HTMLElement).focus({ preventScroll: true }));
		// What stands before it becomes one more, and the link that had the keys goes.
		await writes(
			page,
			"[Results](#results) · [What to look at](#what-to-look-at) · [How it was done](#how-it-was-done)",
			"One.\n\nTwo.",
		);
		await expect(view(page)).toContainText("Two.");
		expect(await now()).toBe(was);
		expect(
			await page.evaluate(() => {
				const { anchorOffset, focusOffset } = getSelection() ?? {};
				return [anchorOffset, focusOffset];
			}),
		).toEqual([27, 9]);
		await expect(view(page)).toBeFocused();
	});

	test("nobody copies other words than they have marked", async ({ page }) => {
		await opens(page, "=long");
		const marks = () =>
			page.evaluate(() => {
				const at = [...document.querySelectorAll("li")].find((one) =>
					one.textContent?.includes("lanes 1 to 4"),
				);
				if (at) getSelection()?.selectAllChildren(at);
				return String(getSelection());
			});
		const now = () => page.evaluate(() => String(getSelection()));
		const was = await marks();
		expect(was).toContain("lanes 1 to 4");
		await writes(page, "## Week 90\n", "## Week ninety\n");
		await expect(
			view(page).getByRole("heading", { name: "Week ninety" }),
		).toBeAttached();
		expect(await now()).toBe(was);
		await writes(page, "lanes 1 to 4", "lanes 2 to 4");
		await expect(view(page).getByText("lanes 2 to 4").first()).toBeAttached();
		expect(await now()).toBe("");
	});

	test("it is looked at without anybody who asks, and one that gets too long is text", async ({
		page,
	}) => {
		test.slow();
		await opens(page, "=short");
		await page.evaluate(() =>
			window.documentDev?.("Two words.", "Three words now."),
		);
		await expect(view(page)).toContainText("Three words now.", {
			timeout: 20_000,
		});
		await writes(page, "", "A long line of words.\n".repeat(20_000));
		await expect(page.locator("[data-slot=text]")).toBeVisible();
		await expect(button(page, "Show as a page")).toHaveCount(0);
		await expect(page.locator("main")).toContainText(
			"It is too long to be shown as a page.",
		);
	});
});

test.describe("as the text that it is", () => {
	test("it is at the same place, and looks for the same", async ({ page }) => {
		await opens(page, "=long");
		await view(page).hover();
		await page.mouse.wheel(0, 6000);
		await expect.poll(() => scrolled(page)).toBe(6000);
		const week = () =>
			view(page).evaluate((at) => {
				const edge = at.getBoundingClientRect().top;
				const all = [...at.querySelectorAll("h3")];
				return all.find((one) => one.getBoundingClientRect().top >= edge - 200)
					?.textContent;
			});
		const was = Number((await week())?.split(" ")[1]);
		await button(page, "Show as text").click();
		const text = page.locator("[data-slot=text]");
		await expect(text).toBeVisible();
		await expect(text).toContainText("## Week");
		const rows = await text.locator("[data-slot=text-row]").allTextContents();
		const weeks = rows.flatMap((row) => /Week (\d+)$/.exec(row)?.[1] ?? []);
		expect(Math.abs(Number(weeks[0]) - was)).toBeLessThan(2);
		await field(page).fill("RNA-090");
		await expect(field(page).locator("..")).toContainText("1/1");
		await button(page, "Show as a page").click();
		await expect(view(page)).toBeVisible();
		await expect(field(page)).toHaveValue("RNA-090");
		await count(page, "1/1");
		const near = Number((await week())?.split(" ")[1]);
		expect(Math.abs(near - 90)).toBeLessThan(3);
	});

	test("the keys stay where they were, and so does what was found", async ({
		page,
	}) => {
		await opens(page, "=long");
		// Several are in sight, and somebody is not on the first of them.
		await page.setViewportSize({ width: 900, height: 900 });
		await field(page).fill("as planned");
		await count(page, "1/96");
		await keys(page, "Enter", "Enter");
		await count(page, "3/96");
		expect(await scrolled(page)).toBe(0);
		// By the keys: the button stays under them.
		await button(page, "Show as text").focus();
		await keys(page, "Enter");
		await expect(button(page, "Show as a page")).toBeFocused();
		await expect(field(page).locator("..")).toContainText("3/96");
		await keys(page, "Enter");
		await expect(button(page, "Show as text")).toBeFocused();
		await count(page, "3/96");
		// By the pointer: they are in the words.
		const box = await button(page, "Show as text").boundingBox();
		await button(page, "Show as text").click();
		await expect(page.locator("[data-slot=text]")).toBeFocused();
		const other = await button(page, "Show as a page").boundingBox();
		expect(other?.x).toBeCloseTo(box?.x ?? 0, 0);
		await keys(page, `${MOD}+f`);
		await expect(field(page)).toBeFocused();
		await button(page, "Show as a page").click();
		await expect(view(page)).toBeFocused();
		await keys(page, `${MOD}+f`);
		await expect(field(page)).toBeFocused();
	});

	test("one that is too long for a page is shown as text at once", async ({
		page,
	}) => {
		await page.goto("/?document=huge");
		const text = page.locator("[data-slot=text]");
		await expect(text).toContainText("# Notes of a year", { timeout: 30_000 });
		await expect(button(page, "Show as a page")).toHaveCount(0);
	});

	test("what is wrong with the file is said as in the other viewers", async ({
		page,
	}) => {
		await page.goto("/?document&file=refused");
		await expect(
			page
				.getByRole("main")
				.getByText("The file is missing or cannot be read."),
		).toBeVisible({ timeout: 30_000 });
		await button(page, "Read it again").click();
		await expect(view(page)).toBeFocused();
		await opens(page, "=short&file=changed");
		await expect(
			page.getByRole("main").getByText("The file has changed since"),
		).toBeVisible();
		await page.goto("/?document=empty");
		await expect(page.getByText("The file is empty")).toBeVisible({
			timeout: 30_000,
		});
	});
});

test.describe("the pictures in it", () => {
	/** One that stands alone has its words under it, and they are not its name too. */
	const shown = (page: Page, name?: string) => {
		const all = view(page).getByRole("button", { name: /^Picture(?:: |$)/ });
		if (!name) return all;
		const words = page.getByText(name, { exact: true });
		return view(page)
			.locator("[data-slot=document-picture]")
			.filter({ has: words })
			.getByRole("button")
			.or(view(page).getByRole("button", { name: `Picture: ${name}` }));
	};
	const VOLCANO = "log2 fold change against p, by gene";
	const asked = (page: Page) =>
		page.evaluate(() => window.picturesDev?.asked ?? []);
	/** Where something stands, once it has stood there for a while. */
	const restsAt = async (what: Locator) => {
		const at = async () => (await what.boundingBox())?.y;
		let was = await at();
		await expect
			.poll(
				async () => {
					const before = was;
					was = await at();
					return before === was;
				},
				{ intervals: [300] },
			)
			.toBe(true);
		return was;
	};

	test("stand where it has them, no wider than it is and never higher than one can see", async ({
		page,
	}) => {
		const outside: string[] = [];
		page.on("request", (request) => {
			if (
				!/^(blob|data):/.test(request.url()) &&
				!request.url().startsWith(DEV)
			)
				outside.push(request.url());
		});
		await opens(page, "=pictures");
		const first = shown(page, VOLCANO).locator("img");
		await expect(first).toBeVisible();
		const box = await first.boundingBox();
		const column = await view(page).locator("p").first().boundingBox();
		expect(box?.width).toBeLessThanOrEqual((column?.width ?? 0) + 0.5);
		expect((box?.width ?? 0) / (box?.height ?? 1)).toBeCloseTo(1.5, 1);
		expect(box?.height).toBeLessThanOrEqual(375);
		// Without words of its own it goes by its path.
		await expect(shown(page, "figures/clear.png")).toBeVisible();
		await view(page).press("End");
		const tall = shown(page, "Every RNA by every layer").locator("img");
		await expect
			.poll(async () => Math.round((await tall.boundingBox())?.height ?? 0))
			.toBe(375);
		// A few pixels stay as small as they are, and in their line.
		const small = await shown(page, "the legend").boundingBox();
		expect([small?.width, small?.height]).toEqual([48, 32]);
		// One of a page is not fetched, and one that is not there is missed.
		await expect(button(page, "Picture: build")).toHaveAttribute(
			"data-slot",
			"prose-link",
		);
		const missing = view(page).getByRole("cell", { name: /layer 4/ });
		await expect(missing).toContainText("There is no such file.");
		expect(await asked(page)).not.toContain("https://ci.example.org/badge.svg");
		expect(outside).toEqual([]);
	});

	test("where one is missing that is said, apart from the words after it", async ({
		page,
	}) => {
		await opens(page, "=short");
		await page.evaluate(() => {
			window.documentDev?.("", "Before ![Loss](gone.png)**after** it.");
			window.dispatchEvent(new Event("focus"));
		});
		// As it is seen, and not only as it stands in the page.
		await expect(view(page)).toHaveText(
			"Before Picture: Loss There is no such file. after it.",
			{ useInnerText: true },
		);
	});

	test("have their words under them, where these say something and stand nowhere else", async ({
		page,
	}) => {
		// Nothing of them was read before.
		await opens(page, "=short&file=slow");
		await writes(
			page,
			"",
			[
				"![Every gene by its fold change](figures/volcano.png)",
				"![volcano](figures/volcano.png)",
				"Words.",
				"In a line: ![A small one](figures/small.png) and words.",
				"And more.",
				"![Figure 2: Reads and transcripts.](figures/by-group.png)",
				"**Figure 2:** reads and transcripts. More of it.",
			].join("\n\n"),
		);
		const captions = page.locator("[data-slot=document-caption]");
		// They are there before the picture is, which has its name for who listens.
		await expect(captions).toHaveText(["Every gene by its fold change"]);
		const waits = view(page).locator("[data-waits] .sr-only");
		await expect(waits).toHaveText([
			"Picture: Every gene by its fold change",
			"Picture: volcano",
			"Picture: A small one",
			"Picture: Figure 2: Reads and transcripts.",
		]);
		await expect(view(page).locator("img")).toHaveCount(4);
		await expect(captions).toHaveText(["Every gene by its fold change"]);
		const first = view(page)
			.getByRole("button", { name: /^Picture/ })
			.first();
		await expect(first).toHaveAccessibleName("Picture");
		await expect(first).toHaveAccessibleDescription(
			"Every gene by its fold change",
		);
		// And they are found.
		await field(page).fill("fold change");
		await count(page, "1/1");
	});

	test("are read when somebody comes near them, and move nobody", async ({
		page,
	}) => {
		await opens(page, "=pictures&file=slow");
		expect(await asked(page)).not.toContain("./figures/all of them.png");
		const item = view(page).getByText("In layer 6 the probe reads");
		await item.evaluate((at) => at.scrollIntoView({ block: "start" }));
		const was = (await item.boundingBox())?.y ?? 0;
		expect(was).toBeLessThan(120);
		await expect.poll(() => asked(page)).toContain("./figures/all of them.png");
		const above = shown(page, "Every RNA by every layer").locator("img");
		await expect(above).toHaveCount(1);
		expect(await restsAt(item)).toBeCloseTo(was, 0);
		// Nor does another width of the pane: under its head stands what stood there, if on more lines.
		const under = async () => {
			const head = (await view(page).boundingBox())?.y ?? 0;
			return ((await restsAt(item)) ?? 0) - head;
		};
		expect(Math.abs(await under())).toBeLessThan(5);
		await page.setViewportSize({ width: 520, height: 500 });
		await expect.poll(under).toBeLessThan(5);
		expect(await under()).toBeGreaterThan(-40);
	});

	test("one is seen large by a press, and somebody comes back to where they were", async ({
		page,
	}) => {
		await opens(page, "=pictures");
		await field(page).fill("layer");
		await count(page, "1/");
		const one = shown(page, "log2 fold change against p, once more");
		await view(page).press("End");
		await expect(one).toBeVisible();
		await one.hover();
		await restsAt(one);
		const was = await scrolled(page);
		await one.click();
		const figure = page.getByRole("application", {
			name: /once more, 2400 by/,
		});
		await expect(figure).toBeFocused();
		// What lies under it takes no keys.
		await keys(page, `${MOD}+f`, "F3");
		await expect(figure).toBeFocused();
		await keys(page, "+", "Enter");
		const copy = button(page, "Copy the area");
		await expect(copy).toBeVisible();
		await copy.click();
		await expect(spoken(page)).toContainText(/copied/i);
		// First the area goes, and then the picture.
		await keys(page, "Escape");
		await expect(button(page, "Copy")).toBeVisible();
		await keys(page, "Escape");
		await expect(figure).toHaveCount(0);
		await expect(one).toBeFocused();
		expect(await scrolled(page)).toBe(was);
		await count(page, "1/");
		await keys(page, "Enter");
		await expect(figure).toBeFocused();
		await button(page, "figures.md").click();
		await expect(one).toBeFocused();
	});

	test("are as their files are now, for whoever comes back to the window", async ({
		page,
	}) => {
		await opens(page, "=pictures");
		const src = () => shown(page, VOLCANO).locator("img").getAttribute("src");
		const was = await src();
		const changes = (path: string, to?: string) =>
			page.evaluate(
				([path, to]) => {
					if (window.picturesDev) window.picturesDev.of[path] = to ?? "";
					window.dispatchEvent(new Event("focus"));
				},
				[path, to] as const,
			);
		// The same one is not drawn anew.
		const times = (await asked(page)).length;
		await changes("figures/volcano.png", "volcano");
		await expect
			.poll(async () => (await asked(page)).length)
			.toBeGreaterThan(times);
		await page.waitForTimeout(300);
		expect(await src()).toBe(was);
		await changes("figures/volcano.png", "lines");
		await expect.poll(src).not.toBe(was);
		const other = await src();
		// The document has it twice, and it is read once. From halfway between them both are near.
		const again = shown(page, "log2 fold change against p, once more");
		await view(page).press("End");
		await expect(again).toBeVisible();
		const middle = async () => {
			const both = [shown(page, VOLCANO), again];
			const tops = await Promise.all(
				both.map(async (one) => (await one.boundingBox())?.y ?? 0),
			);
			return (tops[0] + tops[1]) / 2;
		};
		const by = await middle();
		await view(page).evaluate((at, by) => at.scrollBy(0, by), by - 250);
		await expect.poll(middle).toBeCloseTo(250, -1);
		const all = async () =>
			(await asked(page)).filter((path) => path === "figures/volcano.png")
				.length;
		await page.waitForTimeout(300);
		const before = await all();
		await changes("figures/volcano.png", "lines");
		await expect.poll(all).toBe(before + 1);
		await page.waitForTimeout(300);
		expect(await all()).toBe(before + 1);
		expect(await src()).toBe(other);
		await view(page).press("Home");
		// One that is gone is gone, also where it is seen large.
		await shown(page, VOLCANO).click();
		await expect(page.getByRole("application")).toBeVisible();
		await changes("figures/volcano.png");
		await expect(page.getByRole("application")).toHaveCount(0);
		await expect(view(page)).toContainText("There is no such file.");
		await expect(view(page)).toBeFocused();
		// And with a new text all of them are read again, without anybody who comes back.
		await page.waitForTimeout(300);
		const then = await all();
		await page.evaluate(() => {
			if (window.picturesDev)
				window.picturesDev.of["figures/volcano.png"] = "volcano";
			window.documentDev?.("third layer", "fourth layer");
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await expect(view(page)).toContainText("fourth layer");
		await expect(shown(page, VOLCANO)).toBeVisible();
		expect(await all()).toBe(then + 1);
	});

	test("where some of it is copied they are words", async ({ page }) => {
		await opens(page, "=pictures");
		await expect(shown(page, VOLCANO)).toBeVisible();
		await view(page).focus();
		await keys(page, `${MOD}+a`, `${MOD}+c`);
		await expect
			.poll(() => clipboard(page, "text/html"))
			.toContain(`<div>${VOLCANO}</div>`);
		expect(await clipboard(page, "text/html")).not.toMatch(/blob:|<img/);
	});
});
