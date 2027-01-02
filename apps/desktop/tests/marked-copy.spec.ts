// What a person marks by hand in the conversation, as a letter takes it: what the words are, and nothing of how Studio looks
// (src/design-system/markedCopy.ts).
import { expect, type Page, test } from "@playwright/test";
import { DEV, openShell } from "./shell-page";

test.use({
	baseURL: DEV,
	permissions: ["clipboard-read", "clipboard-write"],
});

const prose = (page: Page) => page.locator("[data-slot=prose]").last();

async function open(
	page: Page,
	says: "report" | "cites" = "report",
	agent: "finished" | "needs-you" = "finished",
) {
	await openShell(page, {
		width: 1360,
		height: 860,
		theme: "dark",
		agent,
		says,
	});
	await expect(prose(page)).toBeVisible();
}
/** From these words to the end of those, by the keys that everybody copies with. */
async function copied(
	page: Page,
	from: string,
	to: string,
	within = prose(page),
) {
	await within.evaluate(
		(el, [from, to]) => {
			const at = (words: string) => {
				const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
				while (texts.nextNode()) {
					const text = texts.currentNode as Text;
					const at = text.data.indexOf(words);
					if (at >= 0) return { text, at };
				}
				throw new Error(`"${words}" does not stand there`);
			};
			const first = at(from);
			const last = at(to);
			getSelection()?.setBaseAndExtent(
				first.text,
				first.at,
				last.text,
				last.at + to.length,
			);
		},
		[from, to],
	);
	return press(page);
}

/** What the keys write of the marked words. */
async function press(page: Page) {
	await page.evaluate(() => navigator.clipboard.writeText("before"));
	await page.keyboard.press("ControlOrMeta+c");
	const read = () =>
		page.evaluate(async () => {
			try {
				const [one] = await navigator.clipboard.read();
				const read = async (type: string) => (await one.getType(type)).text();
				return [await read("text/plain"), await read("text/html")];
			} catch {
				return [];
			}
		});
	await expect.poll(async () => (await read())[1] ?? "").not.toBe("");
	const [plain, html] = await read();
	return { plain, html: html.replace(/^<meta[^>]*>/, "") };
}

test("a letter gets what the words are, and nothing of how Studio looks", async ({
	page,
}) => {
	await open(page);
	const { plain, html } = await copied(page, "Stem 3 in the", "second one?");
	expect(html).not.toMatch(/color|font|class=|data-|<button|<svg|<span|<div/);
	// The bars over the table and the code are Studio's.
	expect(html).not.toContain("python");
	expect(html).toMatch(/^<h3>Stem 3 in the 412 records<\/h3><p><strong>377 of/);
	expect(html).toContain("are <em>preQ1</em> riboswitches");
	expect(html).toContain(
		"<li><p>a <code>G–U</code> pair counts as a pair.</p></li></ul></li>",
	);
	expect(html).toContain("<blockquote><p>Two records say nothing");
	expect(html).toContain('<ol start="1"><li><p>Read <code>');
	// In the line of its words.
	expect(html).toContain("<ul><li><p>☑ The map, as Figure-2</p></li><li><p>☐ ");
	expect(html).toMatch(/text-align:right;[^>]*>104 nt<\/td>/);
	expect(html).toMatch(/text-align:left;[^>]*>SAM<\/td>/);
	expect(plain).toContain("SAM\t128\t128\tG–C\t104 nt");
	expect(plain).toContain("    return len(pairs_that_form) >= pairs");
});

test("a part of a list, a table or code is still one", async ({ page }) => {
	await open(page);
	const list = await copied(page, "counts as a pair", "umap.py");
	expect(list.html).toBe(
		'<ol start="2"><li><ul><li><p>counts as a pair.</p></li></ul></li><li><p>Drew the map with umap.py</p></li></ol>',
	);
	const rows = await copied(page, "97 nt", "Others");
	expect(rows.html).toMatch(
		/^<table><tbody><tr>(?:<td><\/td>){4}<td [^>]*>97 nt<\/td><\/tr>/,
	);
	expect(rows.html).toMatch(
		/<tr><td [^>]*>Others<\/td><\/tr><\/tbody><\/table>$/,
	);
	const code = await copied(page, '"""Stem 3', "kind in");
	expect(code.html).toMatch(
		/^<pre>"""Stem 3 .*\n {4}pairs_that_form = .*<\/pre>$/s,
	);
	// The box before the first of these words is not marked.
	const boxes = await copied(page, "map, as", "The same count");
	expect(boxes.html).toMatch(
		/^<ul><li><p>map, as Figure-2<\/p><\/li><li><p>☐ The same count<\/p><\/li><\/ul>$/,
	);
	// A word of any of them is a word.
	expect((await copied(page, "len(pairs", "_that_form)")).html).toBe(
		"len(pairs_that_form)",
	);
	expect((await copied(page, "coloured", "whether")).html).toBe(
		"coloured by whether",
	);
	expect((await copied(page, "102", "102")).html).toBe("102");
	// What the mark only touches does not come along. It goes from the end of "preQ1" to there.
	const { html } = await copied(page, "which end", "preQ1");
	expect(html).toBe(" riboswitches, ");
});

test("a chip is its words", async ({ page }) => {
	await open(page, "cites");
	await expect(prose(page).locator("[data-slot=ref-chip]")).toHaveCount(10);
	const { plain, html } = await copied(page, "Figure-1", "the energies.");
	const said = [
		"Figure-1 (older version) was drawn before the two duplicates were taken out.",
		"tRNA-controls/RNA-001 has no such stem, and neither has RNA-002 (the link says RNA-003).",
		"Figure-9 (not found in this project) shows the energies.",
	];
	expect(html).toBe(
		`<ul>${said.map((one) => `<li><p>${one}</p></li>`).join("")}</ul>`,
	);
	for (const one of said) expect(plain).toContain(one);
});

/** Every row of the turns that opens in its place. */
async function openRows(page: Page) {
	const closed = page
		.getByRole("log")
		.locator('button[aria-expanded="false"]:not([aria-haspopup]):visible');
	for (let left = await closed.count(); left > 0; left = await closed.count())
		await closed.first().click();
}

test("what stands apart on the page stands apart in a letter", async ({
	page,
}) => {
	await open(page);
	await openRows(page);
	const log = page.getByRole("log");
	await log.evaluate((el) => getSelection()?.selectAllChildren(el));
	const { plain, html } = await press(page);
	// "umap-learn==0.5.73 s" would be another version.
	expect(html).toMatch(
		/<div>pip install umap-learn==0\.5\.7<\/div>(<div>)?3 s</,
	);
	expect(html).toMatch(/<div>Done · \d\d:\d\d<\/div>/);
	expect(html).toContain("<div>RNA-001 Stem 3</div>Is it conserved");
	expect(html).not.toMatch(/<button|<svg|<span|class=|Undo…/);
	// Word for word the same, but for who speaks and when, which is told only to those who hear the page.
	const words = await page.evaluate((html) => {
		const letter = document.createElement("div");
		letter.style.cssText = "position:absolute; user-select:text";
		letter.innerHTML = html;
		document.body.append(letter);
		getSelection()?.selectAllChildren(letter);
		const said = getSelection()?.toString() ?? "";
		letter.remove();
		return said.split(/\s+/).filter((word) => !/^[☑☐]?$/.test(word));
	}, html);
	const spoken = await log
		.locator(".sr-only")
		.evaluateAll((all) => all.map((one) => one.textContent ?? ""));
	const heard = spoken.join(" ").split(/\s+/).filter(Boolean);
	const rest = plain.split(/\s+/).filter(Boolean);
	for (const word of words) {
		expect(rest).toContain(word);
		rest.splice(rest.indexOf(word), 1);
	}
	for (const word of rest) expect(heard).toContain(word);
	// And the words alone are, to the letter, what the browser writes by itself.
	await page.evaluate(() =>
		window.addEventListener("copy", (event) => event.stopPropagation(), true),
	);
	await log.evaluate((el) => getSelection()?.selectAllChildren(el));
	const own = await press(page);
	expect(own.html).toContain("class=");
	expect(plain).toBe(own.plain);
});

test("signs that a letter knows are kept, and nothing that is not seen", async ({
	page,
}) => {
	await open(page);
	await prose(page).evaluate((el) => {
		const words = document.createElement("div");
		words.innerHTML =
			'<p>one<br>two <del>three</del></p><hr><p style="display:none">four</p><p style="visibility:hidden">five</p><table><tbody><tr><td colspan="2">six</td></tr></tbody></table>';
		el.append(words);
		getSelection()?.selectAllChildren(words);
	});
	const { html } = await press(page);
	expect(html).toBe(
		'<p>one<br>two <del>three</del></p><hr><table><tbody><tr><td colspan="2" style="padding:4px 12px 4px 0;text-align:left;vertical-align:top">six</td></tr></tbody></table>',
	);
	// A card within a paragraph would be read as two empty ones, and a row of which nothing is marked is none.
	await prose(page).evaluate((el) => {
		const words = document.createElement("div");
		words.innerHTML =
			"<p><span><div>Figure-2</div><div>a map</div></span></p><table><tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></tbody></table><pre><div>x = 1\n</div><div>y = 2\n</div></pre>";
		const span = words.querySelector("span");
		// Written so it can only be by hand: a browser would take it apart.
		words
			.querySelector("p")
			?.append(
				...(span ? [span] : []),
				...words.querySelectorAll(":scope > div"),
			);
		el.append(words);
		getSelection()?.selectAllChildren(words);
	});
	expect((await press(page)).html).toMatch(
		/^<div>Figure-2<\/div><div>a map<\/div>.*<pre>x = 1\ny = 2\n<\/pre>$/s,
	);
	await prose(page).evaluate((el) => {
		const [one, two] = [...el.querySelectorAll("tr")].slice(-2);
		const end = one.lastElementChild?.firstChild as Text;
		getSelection()?.setBaseAndExtent(
			end,
			1,
			two.querySelector("td") as Element,
			1,
		);
	});
	expect((await press(page)).html).toMatch(/^<table><tbody><tr><td [^>]*>c</);
	// With nothing marked there is nothing to write.
	const isLeft = await page.evaluate(() => {
		getSelection()?.collapseToStart();
		const copy = new ClipboardEvent("copy", {
			bubbles: true,
			cancelable: true,
			clipboardData: new DataTransfer(),
		});
		return document.body.dispatchEvent(copy);
	});
	expect(isLeft).toBe(true);
});

test("lines that the person wrote stay lines", async ({ page }) => {
	await open(page);
	const field = page.locator("[data-slot=composer] textarea");
	await field.fill("cd data\nrm old.csv\n  # keep   the rest");
	await field.press("Enter");
	const log = page.getByRole("log");
	await expect(log).toContainText("rm old.csv");
	const { plain, html } = await copied(page, "cd data", "the rest", log);
	expect(html).toBe(
		"cd data<br>rm old.csv<br>&nbsp; # keep&nbsp;&nbsp; the rest",
	);
	expect(plain).toBe("cd data\nrm old.csv\n  # keep   the rest");
	// A line that did not change has a space before it in a diff.
	await prose(page).evaluate((el) => {
		const lines = document.createElement("div");
		lines.style.whiteSpace = "pre-wrap";
		lines.innerHTML =
			"<div> family,records</div><div>+SAM,128</div><div><b>a</b> b</div>";
		el.append(lines);
		getSelection()?.selectAllChildren(lines);
	});
	expect((await press(page)).html).toBe(
		"<div>&nbsp;family,records</div><div>+SAM,128</div><div>a b</div>",
	);
});

test("a list begins with the number of the first item that is marked", async ({
	page,
}) => {
	await open(page);
	await prose(page).evaluate((el) => {
		// From the right of the words of the first item, where none of them is marked.
		const [first, second] = el.querySelectorAll("ol > li");
		const words = (one: Element) => {
			const all = document.createTreeWalker(one, NodeFilter.SHOW_TEXT);
			const texts: Text[] = [];
			while (all.nextNode()) texts.push(all.currentNode as Text);
			return texts;
		};
		const from = words(first).at(-1) as Text;
		const [to] = words(second);
		getSelection()?.setBaseAndExtent(from, from.length, to, 7);
	});
	expect((await press(page)).html).toMatch(/^<ol start="2"><li><p>[^<]{7}</);
	await prose(page).evaluate((el) => {
		const list = document.createElement("ol");
		list.start = 5;
		list.innerHTML = "<li>five</li><li>six</li><li>seven</li>";
		el.append(list);
		const [, six, seven] = list.children;
		getSelection()?.setBaseAndExtent(six, 0, seven, 1);
	});
	expect((await press(page)).html).toBe(
		'<ol start="6"><li>six</li><li>seven</li></ol>',
	);
});

test("a space that breaks no line is a space", async ({ page }) => {
	await open(page);
	await prose(page).evaluate((el) => {
		const words = document.createElement("p");
		words.textContent = "104\u00a0nt";
		el.append(words);
		getSelection()?.selectAllChildren(words);
	});
	expect(await press(page)).toEqual({ plain: "104 nt", html: "104&nbsp;nt" });
});

test("the words of a request are as clean, and a field keeps its own copy", async ({
	page,
}) => {
	await open(page, "report", "needs-you");
	const card = page.locator("[data-slot=request-card]");
	const { html } = await copied(page, "pip install", "umap-learn", card);
	expect(html).toBe("pip install umap-learn");
	// While those words are marked, what is copied in a field is the field's, and a view's own copy is the view's.
	const left = await page.evaluate(() => {
		const copy = (one: Element) =>
			one.dispatchEvent(
				new ClipboardEvent("copy", {
					bubbles: true,
					cancelable: true,
					clipboardData: new DataTransfer(),
				}),
			);
		const kinds = ["textarea", "input", "div", "canvas"].map((name) => {
			const one = document.createElement(name);
			if (name === "div") one.contentEditable = "true";
			document.body.append(one);
			return [name, copy(one)];
		});
		return Object.fromEntries(kinds);
	});
	expect(left).toEqual({
		textarea: true,
		input: true,
		div: true,
		canvas: false,
	});
	const own = await page.evaluate(() => {
		const view = document.createElement("div");
		document.body.append(view);
		view.addEventListener("copy", (event) => {
			event.clipboardData?.setData("text/plain", "ACGU");
			event.preventDefault();
		});
		const clipboardData = new DataTransfer();
		view.dispatchEvent(
			new ClipboardEvent("copy", {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		);
		return [...clipboardData.types, clipboardData.getData("text/plain")];
	});
	expect(own).toEqual(["text/plain", "ACGU"]);
});

test("a draft that was not sent is in no copy of what is around it", async ({
	page,
}) => {
	await open(page);
	const field = page.locator("[data-slot=composer] textarea");
	await field.fill("a draft of my own");
	// The name that is picked is drawn under the field, and said to whoever listens.
	await field.press("End");
	await field.pressSequentially(" @RNA-01");
	await expect(page.getByRole("option").first()).toBeVisible();
	await field.pressSequentially("7");
	await expect(page.getByRole("option")).toHaveCount(1);
	await field.press("Enter");
	await expect(page.locator("[data-slot=mention]:visible")).toHaveText([
		"@RNA-017",
	]);
	await page.evaluate(() => {
		const choice = document.createElement("select");
		choice.innerHTML = "<option>one of many</option>";
		document.body.append(choice);
		getSelection()?.selectAllChildren(document.body);
	});
	const { plain, html } = await press(page);
	expect(html).toContain("Stem 3 in the 412 records");
	for (const words of ["a draft of my own", "RNA-017", "one of many"]) {
		expect(html).not.toContain(words);
		expect(plain).not.toContain(words);
	}
});

test("what WebKit calls by another name is left out as well", async ({
	page,
}) => {
	await open(page);
	await page.evaluate(() => {
		const styleOf = window.getComputedStyle.bind(window);
		window.getComputedStyle = (one) =>
			new Proxy(styleOf(one), {
				get: (style, name) =>
					name === "userSelect" ? undefined : Reflect.get(style, name),
			});
	});
	const { html } = await copied(page, "Stem 3 in the", "second one?");
	expect(html).toContain("<pre>");
	expect(html).not.toContain("python");
});

test("letters of a drawing are words, and nothing else", async ({ page }) => {
	await open(page);
	const types = await page.evaluate(() => {
		document.body.insertAdjacentHTML(
			"beforeend",
			'<svg id="drawing" style="user-select:text"><text y="20">G12</text><text y="40">C13</text></svg>',
		);
		const text = document.querySelector("#drawing") as Element;
		getSelection()?.selectAllChildren(text);
		const clipboardData = new DataTransfer();
		text.dispatchEvent(
			new ClipboardEvent("copy", {
				bubbles: true,
				cancelable: true,
				clipboardData,
			}),
		);
		return [...clipboardData.types, clipboardData.getData("text/plain")];
	});
	expect(types).toEqual(["text/plain", "G12\nC13"]);
});
