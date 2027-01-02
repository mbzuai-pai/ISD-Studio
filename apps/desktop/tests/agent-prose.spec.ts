// What the agent says at length, as a person sees and uses it, at /?shell (docs/design/workspace-interaction.md, section 3,
// "Prose"). How its Markdown is read is held by markdown.spec.ts.
import { expect, type Page, test } from "@playwright/test";
import { hold } from "./clock";
import { failures, probe } from "./components-page";
import {
	DEV,
	drawn,
	type OpenOptions,
	openShell,
	region,
	settle,
	THEMES,
} from "./shell-page";

test.use({ baseURL: DEV });
test.describe.configure({ mode: "parallel" });

const WIDE = { width: 1360, height: 860 };
const open = (page: Page, more: Partial<OpenOptions> = {}) =>
	openShell(page, { ...WIDE, agent: "finished", says: "report", ...more });
const prose = (page: Page) =>
	region(page, "agent").locator("[data-slot=prose]").last();
const turns = (page: Page) => region(page, "agent").getByRole("log");
const latest = (page: Page) =>
	region(page, "agent").getByRole("button", { name: /^Latest/ });
const copyAnswer = (page: Page) =>
	region(page, "agent").getByRole("button", { name: "Copy the answer" }).last();
const answerCopied = (page: Page) =>
	region(page, "agent")
		.locator("[data-slot=turn-summary]")
		.last()
		.getByRole("status");
/**
 * The agent has begun to write, and goes on only as far as the page's clock is let go: on a slow machine it has ended before a test
 * has looked at what it needs.
 */
const openWriting = async (page: Page, says = "report") => {
	await page.clock.install();
	await hold(page);
	await page.setViewportSize(WIDE);
	await page.goto(`/?shell&theme=dark&agent=working&says=${says}`);
	await expect(turns(page)).toBeVisible({ timeout: 30_000 });
};
/** It writes until this is so. */
const writesUntil = async (page: Page, isSo: () => Promise<boolean>) => {
	for (let i = 0; i < 400; i++) {
		if (await isSo()) return;
		await page.clock.runFor(60);
	}
	throw new Error("It wrote all it had, and this was never so");
};
/** In a panel that a person has made narrow. */
const narrow = async (page: Page) => {
	await prose(page).evaluate((el) => {
		el.style.width = "330px";
	});
	await expect(table(page)).toHaveAttribute("data-more", "right");
};
const code = (page: Page) =>
	prose(page).getByRole("group", { name: "Code: python" });
const table = (page: Page) => prose(page).getByRole("group", { name: "Table" });

test("its headings, lists, table and code are that for assistive technology too", async ({
	page,
}) => {
	await open(page);
	const said = prose(page);
	// They stand under the heading of the turn, which is the third.
	await expect(said.getByRole("heading", { level: 5 })).toHaveText(
		"Stem 3 in the 412 records",
	);
	await expect(said.getByRole("heading", { level: 6 })).toHaveText([
		"By family",
		"What I did",
	]);
	await expect(said.getByRole("columnheader")).toHaveCount(5);
	await expect(said.getByRole("row")).toHaveCount(6);
	await expect(said.getByRole("list")).toHaveCount(3);
	await expect(said.getByRole("listitem").last()).toContainText("Not done: ");
	// None of its signs is left in sight.
	await expect(said).not.toContainText(/\*\*|```|## |\| ---|\]\(/);
});

test("what is wider than the panel scrolls by itself, by the keyboard too, and shows on which side there is more", async ({
	page,
}) => {
	await open(page);
	// The table of a report has room in the panel as it is.
	await expect(table(page)).not.toHaveAttribute("data-more");
	await narrow(page);
	for (const wide of [code(page), table(page)]) {
		await wide.scrollIntoViewIfNeeded();
		await expect(wide).toHaveAttribute("data-more", "right");
		await wide.focus();
		await expect(wide).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect
			.poll(() => wide.evaluate((el) => el.scrollLeft))
			.toBeGreaterThan(0);
		await wide.evaluate((el) => {
			el.scrollLeft = el.scrollWidth;
		});
		await expect(wide).toHaveAttribute("data-more", "left");
	}
	// The names of the rows are still there, on a ground that hides what goes by under them.
	const names = await table(page).evaluate((el) => {
		const [name, next] = el.querySelectorAll("tbody tr:first-child td");
		const at = name.getBoundingClientRect();
		return {
			stays: Math.abs(at.left - el.getBoundingClientRect().left) < 1,
			under: next.getBoundingClientRect().left < at.right,
			seen: document.elementFromPoint(at.right - 2, at.top + 8) === name,
			ground: getComputedStyle(name).backgroundColor,
		};
	});
	expect(names).toMatchObject({ stays: true, under: true, seen: true });
	// What goes by under it fades: "28", all that is left of "128", is a number too.
	expect(
		await table(page).evaluate(
			(el) =>
				getComputedStyle(el.querySelector("tbody td") as Element, "::after")
					.backgroundImage,
		),
	).toContain("linear-gradient");
	expect(names.ground).toMatch(/^rgb\(/);
	await prose(page).evaluate((el) => {
		el.style.width = "";
	});
	// Where all of it is in view it is no stop for the keyboard, and nothing fades.
	await page.setViewportSize({ width: 860, height: 860 });
	await page.locator('button[aria-pressed][aria-label^="Agent"]').click();
	await expect(table(page)).not.toHaveAttribute("data-more");
	await expect(table(page)).not.toHaveAttribute("tabindex");
});

for (const size of [WIDE, { width: 900, height: 620 }])
	test(`nothing that it says makes the panel scroll sideways, at ${size.width} × ${size.height}`, async ({
		page,
	}) => {
		await open(page, size);
		const over = await region(page, "agent").evaluate((el) =>
			[el, ...el.querySelectorAll<HTMLElement>("[role=log], [data-slot=prose]")]
				.filter((one) => one.scrollWidth > one.clientWidth)
				.map((one) => one.dataset.slot ?? one.role),
		);
		expect(over).toEqual([]);
	});

test("Copy gives code and a table as they are used elsewhere, and says that it did", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await open(page);
	const pasted = () => page.evaluate(() => navigator.clipboard.readText());
	const block = prose(page).locator("[data-slot=prose-code]");
	await block.getByRole("button", { name: "Copy code" }).click();
	await expect(block.getByRole("status")).toHaveText("Copied");
	expect(await pasted()).toMatch(/^def has_stem\(/);
	expect(await pasted()).toMatch(
		/\n {4}return len\(pairs_that_form\) >= pairs$/,
	);
	// It can be copied again, and says so again.
	await expect(block.getByRole("status")).toHaveText("", { timeout: 4000 });
	// A spreadsheet has a cell for each, and none of the signs.
	const rows = prose(page).locator("[data-slot=prose-table]");
	await rows.getByRole("button", { name: "Copy table" }).click();
	await expect(rows.getByRole("status")).toHaveText("Copied");
	expect((await pasted()).split("\n").map((row) => row.split("\t"))).toEqual([
		["Family", "Records", "With Stem 3", "Closing pair", "Median length"],
		["SAM", "128", "128", "G–C", "104 nt"],
		["Purine", "102", "102", "G–C", "78 nt"],
		["TPP", "87", "85", "G–C", "97 nt"],
		["preQ1", "48", "17", "A–U", "41 nt"],
		["Others", "47", "45", "varies", "88 nt"],
	]);
});

test("a table and the whole answer have their form where that can be shown", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await open(page);
	const html = () =>
		page.evaluate(async () => {
			const [item] = await navigator.clipboard.read();
			return (await item.getType("text/html")).text();
		});
	await prose(page).getByRole("button", { name: "Copy table" }).click();
	await expect(
		prose(page).locator("[data-slot=prose-table]").getByRole("status"),
	).toHaveText("Copied");
	expect(await html()).toContain(">Closing pair</th>");
	await copyAnswer(page).click();
	await expect(answerCopied(page)).toHaveText("Copied");
	expect(await html()).toContain("<h3>Stem 3 in the 412 records</h3>");
	// It is pasted as it was read, by an editor of a page as well.
	const pasted = await page.evaluate(
		async (from) => {
			const el = document.createElement("div");
			el.innerHTML = from;
			return {
				rows: el.querySelectorAll("tr").length,
				links: [...el.querySelectorAll("a")].map((one) => one.href),
				bold: el.querySelector("strong")?.textContent,
			};
		},
		await html(),
	);
	expect(pasted).toEqual({
		rows: 6,
		links: ["https://rfam.org/family/RF00167"],
		bold: "377 of 412 records",
	});
});

test("the whole answer can be copied as it was written", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await open(page);
	await copyAnswer(page).click();
	await expect(answerCopied(page)).toHaveText("Copied");
	const got = await page.evaluate(() => navigator.clipboard.readText());
	expect(got).toMatch(/^Stem 3 is in 377 of the 412 records\./);
	expect(got).toContain("\n\n## Stem 3 in the 412 records\n\n**377 of 412");
	expect(got).toMatch(/Shall I go on with the second one\?$/);
});

test("Copy that does not work says that", async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: () => Promise.reject(new Error("no")) },
		});
	});
	await open(page);
	const block = prose(page).locator("[data-slot=prose-code]");
	await block.getByRole("button", { name: "Copy code" }).click();
	await expect(block.getByRole("status")).toHaveText("Could not be copied");
});

test("the lines of code can be wrapped where they are longer than the panel is wide, and nowhere else", async ({
	page,
}) => {
	await open(page);
	const wrap = prose(page).getByRole("button", { name: "Wrap lines" });
	await expect(wrap).toHaveAttribute("aria-pressed", "false");
	const before = (await code(page).boundingBox())?.height ?? 0;
	await wrap.click();
	await expect(wrap).toHaveAttribute("aria-pressed", "true");
	await expect(code(page)).not.toHaveAttribute("data-more");
	expect((await code(page).boundingBox())?.height).toBeGreaterThan(before);
	// Focus is still on it, and it takes that back.
	await page.keyboard.press("Enter");
	await expect(code(page)).toHaveAttribute("data-more", "right");
	expect((await code(page).boundingBox())?.height).toBe(before);
	await prose(page).evaluate((el) => {
		el.style.width = "1000px";
	});
	await expect(code(page)).not.toHaveAttribute("data-more");
	await expect(wrap).toHaveCount(0);
});

test("the ring of what scrolls is whole, over the names of the rows too, and fades with nothing", async ({
	page,
}) => {
	await open(page);
	await narrow(page);
	await page.keyboard.press("Tab");
	await table(page).focus();
	const ring = () =>
		table(page).evaluate((el) => {
			const { outlineStyle, outlineWidth, zIndex, position } = getComputedStyle(
				el.parentElement as Element,
				"::after",
			);
			return {
				outlineStyle,
				outlineWidth,
				over: position === "absolute" && zIndex !== "-1",
				faded: getComputedStyle(el).maskImage !== "none",
				own: getComputedStyle(el).outlineStyle,
			};
		});
	expect(await ring()).toEqual({
		outlineStyle: "solid",
		outlineWidth: "2px",
		over: true,
		faded: true,
		own: "none",
	});
	// With the pointer there is none.
	await prose(page).getByText("have Stem 3.").first().click();
	await table(page).click();
	expect((await ring()).outlineStyle).toBe("none");
});

test("Home and End go to the ends of the lines that scroll, and not to those of all that was said", async ({
	page,
}) => {
	await open(page);
	await narrow(page);
	const top = () => turns(page).evaluate((el) => el.scrollTop);
	for (const wide of [table(page), code(page)]) {
		await wide.focus();
		await settle(page);
		const before = await top();
		await page.keyboard.press("End");
		await expect(wide).toHaveAttribute("data-more", "left");
		await page.keyboard.press("Home");
		await expect(wide).toHaveAttribute("data-more", "right");
		await settle(page);
		expect(await top()).toBe(before);
	}
});

test("copying and marking all bring no ring around the turns", async ({
	page,
}) => {
	await open(page);
	await prose(page).getByText("have Stem 3.").first().click();
	await turns(page).focus();
	const style = () =>
		turns(page).evaluate((el) => getComputedStyle(el).outlineStyle);
	for (const key of ["ControlOrMeta+a", "ControlOrMeta+c"]) {
		await page.keyboard.press(key);
		await settle(page);
		expect(await style(), key).toBe("none");
	}
	// Whoever goes on with the keyboard sees where they are.
	await page.keyboard.press("Shift+Tab");
	await page.keyboard.press("Tab");
	await expect.poll(style).not.toBe("none");
	// So does whoever presses any other key, with the same two letters in it or with none of them.
	for (const key of ["ControlOrMeta+Shift+c", "ControlOrMeta+g"]) {
		await prose(page).getByText("have Stem 3.").first().click();
		await turns(page).focus();
		await expect.poll(style, key).toBe("none");
		await page.keyboard.press(key);
		await expect.poll(style, key).not.toBe("none");
	}
});

test("whoever goes up with the keyboard has a way back to the end too", async ({
	page,
}) => {
	await open(page);
	await turns(page).focus();
	// Chromium lets a key go that comes before its last scroll has ended.
	const ends = await turns(page).evaluateHandle((el) => ({
		scroll: new Promise((done) =>
			el.addEventListener("scrollend", done, { once: true }),
		),
	}));
	await page.keyboard.press("PageUp");
	await expect(latest(page)).toBeVisible();
	await ends.evaluate(({ scroll }) => scroll.then(() => {}));
	await page.keyboard.press("End");
	await expect(latest(page)).toHaveCount(0);
	// Also who has gone to something in the turns, and turns the wheel then.
	await copyAnswer(page).focus();
	await page.keyboard.press("Shift+Tab");
	await page.keyboard.press("Tab");
	await expect(copyAnswer(page)).toBeFocused();
	await turns(page).hover();
	await page.mouse.wheel(0, 2000);
	await expect(latest(page)).toHaveCount(0);
	await page.mouse.wheel(0, -600);
	await expect(latest(page)).toBeVisible();
	await page.mouse.wheel(0, 2000);
	await expect(latest(page)).toHaveCount(0);
});

test.describe("a list whose items come apart while it is being written", () => {
	const loose = (page: Page) => prose(page).locator("ol:not([data-tight])");
	const tight = (page: Page) => prose(page).locator("ol[data-tight]");
	test.beforeEach(async ({ page }) => {
		await openWriting(page, "steps");
		await page.clock.runFor(1200);
		await expect(prose(page).getByText(/the 412 records/)).toBeVisible();
		await expect(tight(page)).toHaveCount(1);
	});

	test("keeps what is marked in it", async ({ page }) => {
		const marked = await prose(page).evaluate((el) => {
			const words = document
				.createTreeWalker(
					el.querySelector("li p") as Element,
					NodeFilter.SHOW_TEXT,
				)
				.nextNode() as Text;
			getSelection()?.setBaseAndExtent(words, 0, words, 13);
			return String(getSelection());
		});
		expect(marked).toBe("The alignment");
		await page.clock.resume();
		await expect(loose(page)).toHaveCount(1, { timeout: 15_000 });
		expect(await page.evaluate(() => String(getSelection()))).toBe(marked);
	});

	test("keeps the address that is open", async ({ page }) => {
		const link = prose(page).getByRole("button", { name: "Rfam" });
		await link.click();
		const address = page.getByRole("dialog", { name: "Address" });
		await expect(address).toBeVisible();
		await expect(tight(page)).toHaveCount(1);
		await page.clock.resume();
		await expect(loose(page)).toHaveCount(1, { timeout: 15_000 });
		await expect(address).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(link).toBeFocused();
	});
});

test("a link shows where it leads and goes nowhere", async ({
	page,
	context,
}) => {
	const asked: string[] = [];
	page.on("request", (request) => {
		if (!request.url().startsWith(DEV)) asked.push(request.url());
	});
	const opened: string[] = [];
	context.on("page", (other) => opened.push(other.url()));
	await open(page);
	const at = page.url();
	const link = prose(page).getByRole("button", { name: "Rfam" });
	await link.click();
	const address = page.getByRole("dialog", { name: "Address" });
	await expect(address).toContainText("Leads to rfam.org");
	await expect(address).toContainText("https://rfam.org/family/RF00167");
	await expect(address).not.toContainText("elsewhere");
	await expect(
		address.getByRole("button", { name: "Copy address" }),
	).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(address).toHaveCount(0);
	await expect(link).toBeFocused();
	// One to a file says that it is one.
	await prose(page).getByRole("button", { name: "umap.py" }).click();
	await expect(page.getByRole("dialog", { name: "File" })).toContainText(
		"umap.py",
	);
	expect(page.url()).toBe(at);
	expect(opened).toEqual([]);
	expect(asked).toEqual([]);
});

test("a link whose words name another place says so, and no other link does", async ({
	page,
}) => {
	await open(page, { says: "links" });
	const says = async (name: string, dialog = "Address") => {
		await prose(page).getByRole("button", { name, exact: true }).click();
		const shown = page.getByRole("dialog", { name: dialog });
		await expect(shown).toBeVisible();
		const said = shown.locator("[data-slot=prose-link-says]");
		const what =
			(await said.count()) > 0 ? await said.textContent() : undefined;
		await page.keyboard.press("Escape");
		await expect(shown).toHaveCount(0);
		return what;
	};
	const elsewhere = (place: string) =>
		`The text says ${place}, but this leads elsewhere.`;
	expect(await says("www.rcsb.org/structure/1Y26")).toBe(elsewhere("rcsb.org"));
	expect(await says("help@rfam.org")).toBe(elsewhere("rfam.org"));
	expect(await says("1Y26 at rcsb.org")).toBeUndefined();
	expect(await says("Rfam")).toBeUndefined();
	// The tip says so too, and speaks before the agent does.
	await prose(page)
		.getByRole("button", { name: "www.rcsb.org/structure/1Y26" })
		.hover();
	await expect(page.locator("[data-slot=tooltip-content]")).toHaveText(
		`Leads to rcsb.example.nethttps://rcsb.example.net/structure/1Y26${elsewhere("rcsb.org")}`,
	);
	expect(await says("data/riboswitch-set.csv", "File")).toBeUndefined();
	// A picture is a link too, and nothing loads it.
	await prose(page)
		.getByRole("button", { name: /^Picture: / })
		.click();
	await expect(page.getByRole("dialog", { name: "Address" })).toContainText(
		"A picture: Studio does not load it.",
	);
});

const SAID = "Shall I go on with the second one?";

test("while it writes, no sign of its Markdown flickers, the end stays in view, and half of something is not offered to be copied", async ({
	page,
}) => {
	await openWriting(page);
	const words = prose(page).getByText("have Stem 3.").first();
	await writesUntil(page, () => words.isVisible());
	/** Every sign that stood in sight at any time, and whether Copy stood at what was still written. */
	await prose(page).evaluate((el) => {
		const seen: string[] = [];
		Object.assign(window, { seen });
		const note = (what: string) => {
			if (!seen.includes(what)) seen.push(what);
		};
		new MutationObserver(() => {
			for (const sign of ["**", "```", "](", "| -"])
				if (el.textContent.includes(sign)) note(sign);
			const code = el.querySelector(".prose-code");
			if (code?.querySelector("button") && !/>= pairs$/.test(code.textContent))
				note("copy of half the code");
			const table = el.querySelector(".prose-table");
			if (
				table?.querySelector("button") &&
				!/Others.*nt$/.test(table.textContent)
			)
				note("copy of half the table");
		}).observe(el, { childList: true, characterData: true, subtree: true });
	});
	await page.clock.resume();
	await expect(prose(page).getByText(SAID)).toBeInViewport({
		timeout: 30_000,
	});
	expect(
		await page.evaluate(() => (window as unknown as { seen: string[] }).seen),
	).toEqual([]);
	await expect(prose(page).getByRole("button", { name: /^Copy/ })).toHaveCount(
		2,
	);
	await expect(turns(page)).toContainText("Done");
});

test("what a person marks while it writes stays marked, and stays where it is", async ({
	page,
}) => {
	await openWriting(page);
	const words = prose(page).getByText(/together at the/);
	await writesUntil(page, () => words.isVisible());
	// In the paragraph that is still being written: some of its words, up to its end so far.
	const marked = await prose(page).evaluate((el) => {
		const text = document.createTreeWalker(
			el.querySelector("p") as Element,
			NodeFilter.SHOW_TEXT,
		);
		let last: Text | null = null;
		while (text.nextNode()) last = text.currentNode as Text;
		if (!last) throw new Error("no words");
		const from = Math.min(3, last.data.length - 1);
		getSelection()?.setBaseAndExtent(last, from, last, last.data.length);
		return String(getSelection());
	});
	expect(marked.length).toBeGreaterThan(0);
	const top = () => turns(page).evaluate((el) => el.scrollTop);
	const tall = () => turns(page).evaluate((el) => el.scrollHeight);
	await settle(page);
	const [at, before] = [await top(), await tall()];
	await writesUntil(page, async () => (await tall()) > before + 200);
	expect(await top()).toBe(at);
	expect(await page.evaluate(() => String(getSelection()))).toBe(marked);
	await expect(latest(page)).toBeVisible();
	// They let it go, and go on with what comes by a press.
	await page.evaluate(() => getSelection()?.removeAllRanges());
	await latest(page).click();
	await page.clock.resume();
	await expect(prose(page).getByText(SAID)).toBeInViewport({
		timeout: 30_000,
	});
});

test("marking that began outside the turns holds them too, and whoever goes to the end follows again with words still marked", async ({
	page,
}) => {
	await openWriting(page);
	const words = prose(page).getByText(/together at the/);
	await writesUntil(page, () => words.isVisible());
	const top = () => turns(page).evaluate((el) => el.scrollTop);
	const tall = () => turns(page).evaluate((el) => el.scrollHeight);
	await prose(page).evaluate((el) => {
		// From the head of the panel, which stands before them, into what is being said.
		const head = el.closest("[data-region]")?.querySelector("h2, button");
		const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		const words = text.nextNode();
		if (!head || !words) throw new Error("nothing to mark");
		getSelection()?.setBaseAndExtent(head, 0, words, 2);
	});
	await settle(page);
	const [at, before] = [await top(), await tall()];
	await writesUntil(page, async () => (await tall()) > before + 200);
	expect(await top()).toBe(at);
	// By a key, which takes nothing from what is marked.
	await latest(page).focus();
	await page.keyboard.press("Enter");
	await expect(latest(page)).toHaveCount(0);
	const marked = () => page.evaluate(() => String(getSelection()).length);
	expect(await marked()).toBeGreaterThan(0);
	await turns(page).hover();
	await page.mouse.wheel(0, -300);
	await expect(latest(page)).toBeVisible();
	await page.mouse.wheel(0, 3000);
	await expect(latest(page)).toHaveCount(0);
	await page.clock.resume();
	await expect(prose(page).getByText(SAID)).toBeInViewport({
		timeout: 30_000,
	});
	expect(await marked()).toBeGreaterThan(0);
});

test("whoever goes to the end while a line comes has reached it, though the end is further down by then", async ({
	page,
}) => {
	await openWriting(page);
	await writesUntil(page, () => prose(page).getByRole("table").isVisible());
	await turns(page).hover();
	await page.mouse.wheel(0, -300);
	await expect(latest(page)).toBeVisible();
	/** Scrolls when the next line has come: to where the end was before it, or to some other place. */
	const arrives = async (where: "end" | "above") => {
		await turns(page).evaluate((el, where) => {
			const end = () => el.scrollHeight - el.clientHeight;
			let was = end();
			el.dataset.waits = "";
			const lines = new MutationObserver(() => {
				const now = end();
				if (now - was > 24) {
					lines.disconnect();
					el.scrollTop = where === "end" ? was : was - 60;
					delete el.dataset.waits;
				}
				was = now;
			});
			lines.observe(el, {
				subtree: true,
				childList: true,
				characterData: true,
			});
		}, where);
		await writesUntil(page, () =>
			turns(page).evaluate((el) => el.dataset.waits === undefined),
		);
	};
	await arrives("above");
	await page.clock.runFor(300);
	await expect(latest(page)).toBeVisible();
	await arrives("end");
	await expect(latest(page)).toHaveCount(0);
	await page.clock.resume();
	await expect(prose(page).getByText(SAID)).toBeInViewport({
		timeout: 30_000,
	});
});

test("whoever reads further up while it writes stays there", async ({
	page,
}) => {
	await openWriting(page);
	await writesUntil(page, () => prose(page).getByRole("table").isVisible());
	const top = () => turns(page).evaluate((el) => el.scrollTop);
	await turns(page).hover();
	await page.mouse.wheel(0, -200);
	// The wheel is heard a moment after it was turned: with the button they no longer follow.
	await expect(latest(page)).toBeVisible();
	await settle(page);
	const at = await top();
	const tall = () => turns(page).evaluate((el) => el.scrollHeight);
	const before = await tall();
	await writesUntil(page, async () => (await tall()) > before + 200);
	expect(await top()).toBe(at);
});

for (const theme of THEMES) {
	test(`its words and marks can be read, ${theme}`, async ({ page }) => {
		await open(page, { theme, height: 1900 });
		await settle(page);
		const probes = await probe(prose(page));
		expect(probes.text.length).toBeGreaterThan(20);
		expect(failures(probes)).toEqual([]);
	});

	test(`in forced colours code and the boxes of a list keep an edge, and nothing fades, ${theme}`, async ({
		page,
	}) => {
		await page.emulateMedia({ forcedColors: "active" });
		await open(page, { theme });
		await drawn(page);
		const seen = await prose(page).evaluate((el) =>
			["prose-code", "task-box", "prose-wide"].map((name) => {
				const one = el.querySelector(`.${name}`);
				if (!one) return `no ${name}`;
				const { borderTopWidth, maskImage } = getComputedStyle(one);
				return name === "prose-wide" ? maskImage : borderTopWidth;
			}),
		);
		expect(seen).toEqual(["1px", "1px", "none"]);
	});
}

test("formulas, notes, warnings and comments are drawn, each as what it is", async ({
	page,
}) => {
	await open(page, { says: "signs" });
	const said = prose(page);
	await expect(said.locator("code.prose-math")).toHaveText(
		"y = \\beta_0 + \\beta_1 x_i",
	);
	await expect(said).toContainText("at $5 to $10 a run");
	await expect(said.locator("sub")).toHaveText("2");
	await expect(said.locator("sup")).toHaveText(["-3", "1"]);
	await expect(
		said.locator("blockquote[data-alert=warning] > p.prose-alert"),
	).toHaveText("Warning");
	await expect(said.locator(".prose-comment")).toHaveText(
		"<!-- The table is not for the paper. -->",
	);
	await expect(said.locator(".prose-note")).toContainText(
		"Patro et al., 2017.",
	);
	// A formula as wide as this goes on in the next line: what comes at its end counts too.
	const formula = said.getByRole("group", { name: "Formula" });
	await expect(formula).toContainText("\\mathrm{FDR}_{(i)}");
	await expect(formula).not.toHaveAttribute("data-more");
	// Hebrew stands as it is read, and the marker of its item with it; the next one goes its own way.
	const items = said.locator("li");
	await expect(items.first()).toHaveCSS("direction", "rtl");
	await expect(items.first().locator("p, span").first()).toHaveCSS(
		"direction",
		"rtl",
	);
	await expect(items.last()).toHaveCSS("direction", "ltr");
});
