// What the agent says at length, as a person sees and uses it, at /?shell (docs/design/workspace-interaction.md, section 3,
// "Prose"). How its Markdown is read is held by markdown.spec.ts.
import { expect, type Page, test } from "@playwright/test";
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

test("Copy gives the code as it was written, and says that it did", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await open(page);
	const copy = prose(page).getByRole("button", { name: "Copy code" });
	await copy.click();
	await expect(prose(page).getByRole("status")).toHaveText("Copied");
	const got = await page.evaluate(() => navigator.clipboard.readText());
	expect(got).toMatch(/^def has_stem\(/);
	expect(got).toMatch(/\n {4}return len\(pairs_that_form\) >= pairs$/);
	// It can be copied again, and says so again.
	await expect(prose(page).getByRole("status")).toHaveText("", {
		timeout: 4000,
	});
});

test("Copy that does not work says that", async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: () => Promise.reject(new Error("no")) },
		});
	});
	await open(page);
	await prose(page).getByRole("button", { name: "Copy code" }).click();
	await expect(prose(page).getByRole("status")).toHaveText(
		"Could not be copied",
	);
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
	await expect(address).toContainText("https://rfam.org/family/RF00167");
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

test("while it writes, no sign of its Markdown flickers, the end stays in view, and what the person marked stays marked", async ({
	page,
}) => {
	await open(page, { agent: "working" });
	const first = prose(page).getByText("have Stem 3.").first();
	await expect(first).toBeVisible();
	/** Every sign that stood in sight at any time, looked for after each change. */
	await prose(page).evaluate((el) => {
		const seen: string[] = [];
		Object.assign(window, { seen });
		new MutationObserver(() => {
			const text = el.textContent;
			for (const sign of ["**", "```", "](", "| -"])
				if (text.includes(sign) && !seen.includes(sign)) seen.push(sign);
		}).observe(el, { childList: true, characterData: true, subtree: true });
	});
	await prose(page).evaluate((el) => {
		const words = el.querySelector("p strong")?.firstChild;
		if (!words) throw new Error("no words");
		getSelection()?.selectAllChildren(words.parentElement as Element);
	});
	await expect(
		prose(page).getByText("Shall I go on with the second one?"),
	).toBeInViewport({ timeout: 20_000 });
	expect(
		await page.evaluate(() => (window as unknown as { seen: string[] }).seen),
	).toEqual([]);
	expect(await page.evaluate(() => String(getSelection()))).toBe(
		"377 of 412 records",
	);
	await expect(turns(page)).toContainText("Done");
});

test("whoever reads further up while it writes stays there", async ({
	page,
}) => {
	await open(page, { agent: "working" });
	await expect(prose(page).getByRole("table")).toBeVisible();
	await turns(page).hover();
	await page.mouse.wheel(0, -200);
	await settle(page);
	const top = () => turns(page).evaluate((el) => el.scrollTop);
	const at = await top();
	const tall = () => turns(page).evaluate((el) => el.scrollHeight);
	const before = await tall();
	await expect.poll(tall, { timeout: 15_000 }).toBeGreaterThan(before + 200);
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
