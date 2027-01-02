// What a second reviewer found in the window of the document viewer: each of these failed at 204cbe64, but for what is said to have
// held already, which no test noticed when it was broken on purpose.
import { expect, type Page, test } from "@playwright/test";
import { keysAfter } from "../src/viewers/document/changed";
import { DEV } from "./components-page";

test.use({
	baseURL: DEV,
	viewport: { width: 900, height: 500 },
	permissions: ["clipboard-read", "clipboard-write"],
});
const view = (page: Page) => page.locator("[data-slot=document]");
const field = (page: Page) => page.getByRole("textbox");
const button = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });
const changes = (page: Page, all: readonly (readonly [string, string])[]) =>
	page.evaluate((all) => {
		for (const [words, others] of all) window.documentDev?.(words, others);
	}, all);
const looks = (page: Page) =>
	page.evaluate(() => window.dispatchEvent(new Event("focus")));
const writes = async (page: Page, words: string, others: string) => {
	await changes(page, [[words, others]]);
	await looks(page);
};
async function opens(page: Page, text?: string, query = "=short") {
	await page.goto(`/?document${query}`);
	await expect(view(page)).toBeVisible({ timeout: 30_000 });
	await page.evaluate(() => document.fonts.ready);
	if (text === undefined) return;
	await writes(page, "", text);
	await expect(
		view(page).getByText("The very end.", { exact: true }),
	).toBeAttached({ timeout: 20_000 });
}
const clipboard = (page: Page, type: string) =>
	page.evaluate(async (type) => {
		try {
			const [item] = await navigator.clipboard.read();
			return await (await item.getType(type)).text();
		} catch {
			// Something else was written meanwhile.
			return "";
		}
	}, type);
const copies = async (page: Page) => {
	await page.evaluate(() => navigator.clipboard.writeText("-"));
	await page.keyboard.press("ControlOrMeta+c");
	await expect.poll(() => clipboard(page, "text/plain")).not.toBe("-");
};
/** How far under the edge of the view these words stand, wherever they do. */
const downOf = (page: Page, words: string) =>
	view(page).evaluate((view, words) => {
		const walks = document.createTreeWalker(view, NodeFilter.SHOW_TEXT);
		while (walks.nextNode()) {
			const text = walks.currentNode as Text;
			const at = text.data.indexOf(words);
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(text, at);
			range.setEnd(text, at + words.length);
			return Math.round(
				range.getBoundingClientRect().top - view.getBoundingClientRect().top,
			);
		}
		return Number.NaN;
	}, words);
const goesTo = async (page: Page, words: string, down = 0) => {
	const by = (await downOf(page, words)) - down;
	await view(page).evaluate((view, by) => {
		view.scrollTop += by;
	}, by);
};
const lines = (from: number, to: number, of: (n: number) => string) =>
	Array.from({ length: to - from }, (_, i) => of(from + i)).join("\n");

test("what is drawn goes by what it is, and not by how many stand over it", () => {
	const was = [0, 1, 2, 3];
	expect(keysAfter([], was)).toEqual(was);
	// One comes over the second, and the last is another one.
	expect(
		keysAfter(
			[
				{ was: [1, 1], now: [1, 2] },
				{ was: [3, 4], now: [4, 5] },
			],
			was,
		),
	).toEqual([0, 4, 1, 2, 3]);
	// Two stand where one stood, and nobody can say which of them it is.
	expect(keysAfter([{ was: [1, 2], now: [1, 3] }], was)).toEqual([
		0, 4, 5, 2, 3,
	]);
	expect(keysAfter([{ was: [0, 2], now: [0, 0] }], was)).toEqual([2, 3]);
});

test.describe("where a block of the same kind comes over it", () => {
	const code = (words: string) => `\`\`\`bash\n${words}\n\`\`\``;
	test("the keys stay on what had them", async ({ page }) => {
		await opens(
			page,
			`# A\n\n${code("first command")}\n\n${code("second command")}\n\nThe very end.`,
		);
		await button(page, "Copy code").nth(1).focus();
		await writes(page, "# A\n\n", `# A\n\n${code("new command")}\n\n`);
		await expect(view(page)).toContainText("new command");
		await page.evaluate(() => navigator.clipboard.writeText("-"));
		await page.keyboard.press("Enter");
		await expect
			.poll(() => clipboard(page, "text/plain"))
			.toBe("second command");
	});
	test("the lines of the same code are wrapped", async ({ page }) => {
		const long = (words: string) =>
			code(Array(40).fill(`--${words} value`).join(" "));
		await opens(
			page,
			`# A\n\n${long("first")}\n\n${long("second")}\n\nThe very end.`,
		);
		await button(page, "Wrap lines").nth(1).click();
		const wrapped = view(page).locator("pre[data-wraps]");
		await expect(wrapped).toContainText("--second");
		await writes(page, "# A\n\n", `# A\n\n${long("new")}\n\n`);
		await expect(view(page)).toContainText("--new");
		await expect(wrapped).toHaveCount(1);
		await expect(wrapped).toContainText("--second");
	});
});

test.describe("what somebody reads stays where it is", () => {
	const row = (n: number) => `| RNA-${n}x | ${n % 7} |`;
	const table = `| A | B |\n| --- | --- |\n${lines(0, 300, row)}`;
	for (const [name, words, down] of [
		["in the middle of it", "RNA-150x", 0],
		// The line that has changed is the first in sight.
		["at its head", "RNA-0x", 90],
	] as const)
		test(`in a table that grows under a line that changes too, ${name}`, async ({
			page,
		}) => {
			await opens(
				page,
				`${"Words.\n\n".repeat(20)}Updated at 12:30.\n\n${table}\n\nBehind it.\n\nThe very end.`,
			);
			await goesTo(page, words, down);
			const was = await downOf(page, words);
			await changes(page, [
				["Updated at 12:30.", "Updated at 12:31."],
				[row(299), `${row(299)}\n${lines(1000, 1020, row)}`],
			]);
			await looks(page);
			await expect(view(page).getByText("RNA-1019x")).toBeAttached();
			expect(Math.abs((await downOf(page, words)) - was)).toBeLessThan(2);
		});
	for (const [name, words, others] of [
		[
			"at its end",
			"line 299x",
			`line 299x\n${lines(1000, 1020, (n) => `line ${n}x`)}`,
		],
		[
			"at its head",
			"line 0x",
			`${lines(1000, 1020, (n) => `line ${n}x`)}\nline 0x`,
		],
	] as const)
		test(`in code that grows ${name}`, async ({ page }) => {
			const code = `\`\`\`text\n${lines(0, 300, (n) => `line ${n}x`)}\n\`\`\``;
			await opens(
				page,
				name === "at its end"
					? `Words.\n\n${code}\n\nBehind it.\n\nThe very end.`
					: `The very end.\n\n${code}`,
			);
			await goesTo(page, "line 150x");
			await writes(page, words, others);
			await expect(view(page).getByText("line 1019x")).toBeAttached();
			expect(Math.abs(await downOf(page, "line 150x"))).toBeLessThan(2);
		});
	test("where a way leads back to, in a list that has grown at its head", async ({
		page,
	}) => {
		const item = (n: number) => `- item ${n}x`;
		await opens(
			page,
			`# The head\n\n${lines(0, 200, item)}\n- see [the end](#the-end)\n${lines(200, 400, item)}\n\n## The end\n\n${"Words.\n\n".repeat(40)}The very end.`,
		);
		await goesTo(page, "item 199x", 50);
		await button(page, "the end").click();
		await writes(
			page,
			`${item(0)}\n`,
			`${lines(1000, 1020, item)}\n${item(0)}\n`,
		);
		await expect(view(page).getByText("item 1019x")).toBeAttached();
		await button(page, "Back to where you were").click();
		expect(Math.abs((await downOf(page, "item 199x")) - 50)).toBeLessThan(3);
	});
	test("for who goes to a heading after they have found something", async ({
		page,
	}) => {
		await opens(page, undefined, "=long");
		await field(page).fill("RNA-040");
		const on = () =>
			page.evaluate(() => CSS.highlights.get("document-on")?.size ?? 0);
		await expect.poll(on).toBe(1);
		await button(page, "Headings").click();
		await page.getByRole("menuitemradio", { name: /^Week 90,/ }).click();
		const heading = view(page).getByRole("heading", { name: "Week 90" });
		await expect(heading).toBeFocused();
		await expect(heading).toBeInViewport();
		await page.keyboard.press("Escape");
		await expect(field(page)).toHaveValue("");
		// Only once nothing is looked for any more would it go back.
		await expect.poll(on).toBe(0);
		await expect(heading).toBeInViewport();
	});
	test("and the keys stay in a document that is empty for a while", async ({
		page,
	}) => {
		await opens(page, "See [one](data/one.csv).\n\nThe very end.");
		await button(page, "one").focus();
		await writes(page, "", "");
		await expect(view(page)).toContainText("The file is empty");
		await expect(view(page)).toBeFocused();
	});
});

test.describe("the list of headings", () => {
	test("says the same one after another has come over it", async ({ page }) => {
		const row = (name: RegExp) =>
			page.getByRole("menuitemradio", { name, checked: true });
		await opens(
			page,
			"# A\n\nWords.\n\n## B\n\nWords.\n\n## C\n\nThe very end.",
		);
		await button(page, "Headings").click();
		await page.getByRole("menuitemradio", { name: /^B/ }).click();
		await writes(page, "## B", "## New\n\nWords.\n\n## B");
		await expect(view(page)).toContainText("New");
		await button(page, "Headings").click();
		await expect(row(/^B/)).toBeVisible();
	});
	test("can be opened in the narrowest pane that there is", async ({
		page,
	}) => {
		// The body of a viewer beside the inspector, as the design system has it, and the room around it here.
		await opens(page, undefined, `=long&width=${220 + 32}`);
		const [pane, its] = await Promise.all([
			view(page).boundingBox(),
			button(page, "Headings").boundingBox(),
		]);
		expect(its?.x).toBeGreaterThanOrEqual(pane?.x ?? Number.NaN);
		await button(page, "Headings").click();
		await expect(page.getByRole("menu")).toBeVisible();
	});
});

test.describe("from the text to the page, and back", () => {
	const entry = (n: number) => `Entry ${n}x of the log.\n`;
	const HEAD = "The very end.\n\n";
	const text = `${HEAD}${lines(0, 200, entry)}`;
	const more = [HEAD, `${HEAD}${lines(1000, 1050, entry)}\n`] as const;
	const isHere = (page: Page) =>
		expect(view(page).getByText("Entry 100x")).toBeInViewport();
	async function asText(page: Page) {
		await goesTo(page, "Entry 100x");
		await button(page, "Show as text").click();
		await expect(
			page.locator("[data-slot=text]").getByText("Entry 100x"),
		).toBeInViewport({ timeout: 15_000 });
	}
	test("it is the same place, where the file has changed since the text looked last", async ({
		page,
	}) => {
		await opens(page, text);
		await asText(page);
		await changes(page, [more]);
		await button(page, "Show as a page").click();
		await expect(view(page).getByText("Entry 1049x")).toBeAttached();
		await isHere(page);
	});
	test("and where the page looked last", async ({ page }) => {
		await opens(page, text);
		await goesTo(page, "Entry 100x");
		await changes(page, [more]);
		await button(page, "Show as text").click();
		await expect(
			page.locator("[data-slot=text]").getByText("Entry 100x"),
		).toBeInViewport();
	});
	test("no older page is shown than the text, however long it takes, and it is the same place", async ({
		page,
	}) => {
		test.slow();
		await opens(page, text, "=short&file=slow");
		await asText(page);
		await writes(page, ...more);
		const lines = page.locator("[data-slot=text]");
		// The text stays at its line, in which another entry stands now.
		await expect(lines.getByText("Entry 51x")).toBeInViewport({
			timeout: 20_000,
		});
		// Every state of the page that is ever shown.
		await page.evaluate(() => {
			const shown: boolean[] = [];
			Object.assign(window, { shown });
			const looks = () => {
				const page = document.querySelector("[data-slot=document]");
				if (page)
					shown.push(page.textContent?.includes("Entry 1049x") ?? false);
				requestAnimationFrame(looks);
			};
			looks();
		});
		await button(page, "Show as a page").click();
		// Nobody has to wonder whether they have pressed it.
		await expect(page.getByText(/^Reading README\.md/)).toBeVisible();
		await expect(view(page)).toBeVisible({ timeout: 20_000 });
		await expect(view(page).getByText("Entry 51x")).toBeInViewport();
		expect(
			await page.evaluate(
				() => (window as unknown as { shown: boolean[] }).shown,
			),
		).not.toContain(false);
	});
});

test.describe("what is copied", () => {
	const marks = (
		page: Page,
		[from, to]: readonly (readonly [string, number, number])[],
	) =>
		view(page).evaluate(
			(view, [from, to]) => {
				const of = ([name, nth, offset]: readonly [string, number, number]) =>
					[view.querySelectorAll(name)[nth], offset] as const;
				getSelection()?.setBaseAndExtent(...of(from), ...of(to));
			},
			[from, to] as const,
		);
	test("has an error that stands under a number apart from it", async ({
		page,
	}) => {
		await opens(
			page,
			"| A | B |\n| --- | --- |\n| 71<sub>1.3</sub> | 0.81<sub>0.02</sub> |\n| t<sub>1/2</sub> | 71.2<sub>±0.3</sub> |\n\nIt is 10<sup>6[^1]</sup>, and CO<sub>2</sub>.\n\n[^1]: A note.\n\nThe very end.",
		);
		await marks(page, [
			["tbody", 0, 0],
			["tbody", 0, 2],
		]);
		await copies(page);
		const said = "71_(1.3)\t0.81_(0.02)\nt1/2\t71.2±0.3";
		expect(await clipboard(page, "text/plain")).toBe(said);
		// A spreadsheet that takes the table would read 711.3 otherwise.
		const words = (html: string) =>
			/<td style="([^"]*)">71<sub>/.exec(html)?.[1] ?? "";
		expect(words(await clipboard(page, "text/html"))).toContain(
			"mso-number-format",
		);
		await button(page, "Copy table").click();
		await expect
			.poll(() => clipboard(page, "text/plain"))
			.toBe(`A\tB\n${said}`);
		expect(words(await clipboard(page, "text/html"))).toContain(
			"mso-number-format",
		);
		await marks(page, [
			["[data-document] > p", 0, 0],
			["[data-document] > p", 0, 5],
		]);
		await copies(page);
		expect(await clipboard(page, "text/plain")).toBe("It is 10⁶[1], and CO₂.");
	});
	test("keeps its columns where it begins at a row, and is no more than is marked", async ({
		page,
	}) => {
		await opens(
			page,
			"| A | B |\n| --- | --- |\n| a | b |\n| c | d |\n| e | f |\n\nThe very end.",
		);
		await marks(page, [
			["tbody tr", 0, 1],
			["tbody", 0, 2],
		]);
		await copies(page);
		expect(await clipboard(page, "text/plain")).toBe("\tb\nc\td");
		// This held already, and nothing tested it: from one row up to another.
		await marks(page, [
			["tbody", 0, 1],
			["tbody", 0, 2],
		]);
		await copies(page);
		expect(await clipboard(page, "text/plain")).toBe("c\td");
	});
	test("has nothing of what Studio says where a picture is missing, and nothing is found in that", async ({
		page,
	}) => {
		await opens(page, "Before ![Loss](gone.png)**after** it.\n\nThe very end.");
		await expect(view(page)).toContainText("There is no such file.");
		await view(page)
			.locator("p")
			.last()
			.evaluate((last) => {
				const first = last.previousElementSibling as Element;
				getSelection()?.setBaseAndExtent(
					first,
					0,
					last,
					last.childNodes.length,
				);
			});
		await view(page).focus();
		await copies(page);
		expect(await clipboard(page, "text/plain")).toBe(
			"Before Picture: Loss after it.\n\nThe very end.",
		);
		await field(page).fill("no such file");
		await expect(field(page).locator("..")).toContainText("None");
	});
	test("has no formula in a table over several answers either", async ({
		page,
	}) => {
		await page.goto("/?shell&theme=dark&agent=finished&says=report");
		const cell = page.locator("[data-slot=prose] td").first();
		await expect(cell).toBeVisible({ timeout: 30_000 });
		await page.evaluate(() => {
			const all = [...document.querySelectorAll("[data-slot=prose]")];
			const one = document.querySelector("[data-slot=prose] td") as Element;
			one.textContent = '=HYPERLINK("a")';
			const last = all.at(-1)?.lastElementChild as Element;
			getSelection()?.setBaseAndExtent(
				document.querySelector("[data-slot=transcript]") ?? document.body,
				0,
				last,
				last.childNodes.length,
			);
		});
		await copies(page);
		const text = await clipboard(page, "text/plain");
		expect(text).toContain(`'=HYPERLINK("a")\t`);
		expect(text).not.toMatch(/(?:^|[\n\t])=HYPERLINK/);
	});
	test("says who said what over several answers, as the browser does (held already)", async ({
		page,
	}) => {
		await page.goto("/?shell&theme=dark&agent=finished&says=signs");
		const all = page.locator("[data-slot=prose]");
		await expect(all.nth(2)).toBeVisible({ timeout: 30_000 });
		const words = async (from: number) => {
			await page.evaluate((from) => {
				const all = document.querySelectorAll("[data-slot=prose]");
				const last = all[2].lastElementChild as Element;
				getSelection()?.setBaseAndExtent(
					all[from],
					0,
					last,
					last.childNodes.length,
				);
			}, from);
			await copies(page);
			return clipboard(page, "text/plain");
		};
		const said = await words(0);
		expect(said).toContain("10⁻³");
		expect(said).toMatch(/\nYou · [\d:]+\n/);
		expect(said).toMatch(/\nAgent 1 · turn 2\n/);
		// Nor is anything left out that stands beside a single one.
		await page.evaluate(() => {
			const [first] = document.querySelectorAll("[data-slot=prose]");
			const walks = document.createTreeWalker(
				document.body,
				NodeFilter.SHOW_TEXT,
			);
			while (walks.nextNode())
				if (walks.currentNode.textContent?.startsWith("How many records"))
					return getSelection()?.setBaseAndExtent(
						walks.currentNode,
						0,
						first,
						first.childNodes.length,
					);
		});
		await copies(page);
		expect(await clipboard(page, "text/plain")).toMatch(
			/^How many records[^\n]*\nAgent 1 · turn 1\n[\s\S]*in every record\.$/,
		);
	});
});

test.describe("what is found", () => {
	const on = (page: Page) =>
		page.evaluate(() =>
			[...(CSS.highlights.get("document-on") ?? [])].map(String),
		);
	test("is no number with what is lowered behind it, or with a note behind its full stop", async ({
		page,
	}) => {
		await opens(
			page,
			"A mean of 71<sub>1.3</sub>, 5₂ and MgCl₂, in 377 of 412.[^1]\n\n[^1]: A note.\n\nThe very end.",
		);
		const count = field(page).locator("..");
		for (const [words, ...all] of [
			["71", "71"],
			["711.3"],
			["1.3", "1.3"],
			["711"],
			["412", "412"],
			["412.1"],
			["mgcl2", "MgCl₂"],
			["52"],
		]) {
			await field(page).fill(words);
			await expect(field(page)).toHaveValue(words);
			// What the one before had is still there for a moment.
			await expect.poll(() => on(page), words).toEqual(all);
			await expect(count).toContainText(all.length ? "1/1" : "None");
		}
	});
	test("is what was marked, also where a digit of it is raised", async ({
		page,
	}) => {
		await opens(
			page,
			"Of 106 others there are 10<sup>6</sup> reads.\n\nThe very end.",
		);
		await view(page)
			.locator("sup")
			.evaluate((at) => {
				const walks = document.createTreeWalker(
					at.parentElement as Element,
					NodeFilter.SHOW_TEXT,
				);
				walks.nextNode();
				const before = walks.currentNode as Text;
				getSelection()?.setBaseAndExtent(
					before,
					before.data.lastIndexOf("10"),
					at,
					at.childNodes.length,
				);
			});
		await view(page).focus();
		await page.keyboard.press("ControlOrMeta+f");
		await expect(field(page)).toHaveValue("10⁶");
		await expect(field(page).locator("..")).toContainText("1/1");
		expect(
			await page.evaluate(
				() =>
					[
						...(CSS.highlights.get("document-on") ?? []),
					][0]?.endContainer.parentElement?.closest("sup") !== null,
			),
		).toBe(true);
	});
});
