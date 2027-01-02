import { expect, type Page, test } from "@playwright/test";
import { DEV, layoutKey, openShell, region, routeModule } from "./shell-page";

// What the agent names in its words, as chips (docs/design/workspace-interaction.md, section 3, "Prose"). The answer is `CITES` in
// src/workspace/dev/report.ts, and what stands behind its addresses is told by src/workspace/dev/names.ts.
test.use({ baseURL: DEV });

const open = (page: Page, more = {}) =>
	openShell(page, {
		width: 1360,
		height: 860,
		agent: "finished",
		says: "cites",
		...more,
	});
const LONG =
	"NZ_CP009273.1_Escherichia_coli_BW25113_chromosome_complete_genome_4631469-4640942";
/** No answer comes before `answers`: how fast a machine is does not matter then. `then` is what becomes of it. */
const holds = (page: Page, then = "return found;") =>
	routeModule(page, "workspace/dev/names.ts", async (route) => {
		const response = await route.fetch();
		const own = await response.text();
		const as = "export async function lookUp(";
		expect(own).toContain(as);
		await route.fulfill({
			response,
			body: `${own.replace(as, "async function theirs(")}
				const looks = { isHeld: true, waiting: [], asked: 0, told: 0 };
				window.looks = looks;
				export async function lookUp(address) {
					looks.asked++;
					if (looks.isHeld) await new Promise((go) => looks.waiting.push(go));
					const found = await theirs(address);
					setTimeout(() => looks.told++, 50);
					${then}
				}`,
		});
	});
type Looks = {
	isHeld: boolean;
	waiting: (() => void)[];
	asked: number;
	told: number;
};
const looks = (page: Page, isHeld: boolean) =>
	page.evaluate((isHeld) => {
		const { looks } = window as unknown as { looks: Looks };
		looks.isHeld = isHeld;
		if (!isHeld) for (const go of looks.waiting.splice(0)) go();
	}, isHeld);
const areTold = (page: Page) =>
	page.waitForFunction(() => {
		const { looks } = window as unknown as { looks: Looks };
		return looks.asked > 0 && looks.told === looks.asked;
	});
const prose = (page: Page) =>
	region(page, "agent").locator("[data-slot=prose]").last();
const chips = (page: Page) => prose(page).locator("[data-slot=ref-chip]");
/** It has a small card where there is more to say than it says itself. */
const chip = (page: Page, name: string) =>
	prose(page).getByRole("button", { name, exact: true });
const links = (page: Page) => prose(page).locator("[data-slot=prose-link]");
const peek = (page: Page) => page.locator("[data-slot=peek-card-body]");
/** In whatever width, the sign after a chip or a link is in its line. */
async function noSignIsAlone(page: Page) {
	for (let width = 200; width <= 380; width += 1) {
		const alone = await prose(page).evaluate((el, width) => {
			el.style.width = `${width}px`;
			return [...el.querySelectorAll("[data-slot=prose-beside]")].flatMap(
				(beside) => {
					const sign = beside.lastChild;
					if (sign?.nodeType !== Node.TEXT_NODE || !sign.textContent) return [];
					const range = document.createRange();
					range.selectNode(sign);
					const { top, bottom } = range.getBoundingClientRect();
					const it = beside.lastElementChild?.getBoundingClientRect();
					return it && bottom > it.top && top < it.bottom
						? []
						: [beside.textContent];
				},
			);
		}, width);
		expect(alone, `at ${width} px`).toEqual([]);
	}
}
/** The agent says this in place of what it names on the page. "PROJECT" is the project's address. */
async function agentSays(page: Page, words: string) {
	await routeModule(page, "workspace/dev/report.ts", async (route) => {
		const response = await route.fetch();
		const own = await response.text();
		const as = "export const CITES = ";
		expect(own).toContain(as);
		await route.fulfill({
			response,
			body: `${own.replace(as, "const THEIRS = ")}
				export const CITES = ${JSON.stringify(words)}.replaceAll("PROJECT", PROJECT);`,
		});
	});
}
/** Where the letters stand that begin in this element. */
const baseline = (page: Page, selector: string, at = 0) =>
	prose(page).evaluate(
		(el, [selector, at]) => {
			const within = el.querySelectorAll(selector as string)[at as number];
			const mark = document.createElement("span");
			mark.style.cssText = "display:inline-block;width:0;height:0";
			within.prepend(mark);
			const { bottom } = mark.getBoundingClientRect();
			mark.remove();
			return bottom;
		},
		[selector, at] as const,
	);

test("a thing that the agent names is a chip, by the name that Studio knows", async ({
	page,
}) => {
	await open(page);
	await expect(chips(page)).toHaveCount(10);
	await expect(prose(page).locator("p").first()).toHaveText(
		"The stem that Figure-2 marks is at RNA-012:35–52, and the same hairpin RNA-014:30–37 stands in 47 records of riboswitch-set.",
	);
	const items = prose(page).locator("li");
	await expect(items).toHaveText([
		// "Figure 1" is Figure-1.
		/^Figure-1 \(older version\) was drawn before/,
		// The agent said which of two it means. And where a link leads to another record than it names, that is said.
		"tRNA-controls/RNA-001 has no such stem, and neither has RNA-002 (the link says RNA-003).",
		"Figure-9 (not found in this project) shows the energies.",
	]);
	// What a long name begins with says enough beside its icon.
	await expect(prose(page).locator("tbody td:first-child")).toHaveText([
		"RNA-012",
		"NZ_CP009273.1…",
	]);
	await expect(chip(page, "RNA-002, the link says RNA-003")).toBeVisible();
	await expect(chip(page, "Figure-1, older version")).toBeVisible();
	// Who hears the page has no layout to go by.
	await expect(
		chip(page, "Figure-1, older version"),
	).toHaveAccessibleDescription("Artifact. Path figures/Figure-1.svg.");
	await expect(chip(page, "RNA-012:35–52")).toHaveAccessibleDescription(
		"Region. Dataset riboswitch-set. Length 18 nt.",
	);
	await expect(chip(page, "Figure-9, not found in this project")).toBeVisible();
	// A file cannot be looked up yet, and a page is none of the project's things: they stay links.
	await expect(links(page)).toHaveText(["data/stems.csv", "Rfam"]);
});

test("a chip says more to whoever rests on it or presses it", async ({
	page,
}) => {
	await open(page);
	await chip(page, "RNA-012:35–52").hover();
	await expect(peek(page)).toHaveText(
		/^RNA-012:35–52riboswitch-set · 18 nt[ACGU]{18}$/,
	);
	await page.keyboard.press("Escape");
	await expect(peek(page)).toHaveCount(0);
	// It stands over the chip, and leaves what is read next alone.
	await chip(page, "RNA-002, the link says RNA-003").click();
	await expect(peek(page)).toHaveText("RNA-003riboswitch-set · 72 nt");
	const over = await page.locator("[data-slot=peek-card]").boundingBox();
	const it = await chip(page, "RNA-002, the link says RNA-003").boundingBox();
	expect((over?.y ?? 0) + (over?.height ?? 0)).toBeLessThan(it?.y ?? 0);
	await page.keyboard.press("Escape");
	// Where there is no room over it, it stands under it.
	const first = chip(page, "RNA-012:35–52");
	await first.evaluate((el) => el.scrollIntoView({ block: "start" }));
	await first.click();
	await expect(peek(page)).toHaveCount(1);
	const under = await page.locator("[data-slot=peek-card]").boundingBox();
	const top = await first.boundingBox();
	expect(under?.y ?? 0).toBeGreaterThan(top?.y ?? 0);
	await page.keyboard.press("Escape");
	// A name that has no place to break stays inside.
	await chip(page, LONG).click();
	await expect(peek(page)).toContainText(LONG);
	expect(
		await page
			.locator("[data-slot=peek-card]")
			.evaluate((el) =>
				[...el.querySelectorAll("*")].every(
					(one) =>
						one.getBoundingClientRect().right <=
						el.getBoundingClientRect().right,
				),
			),
	).toBe(true);
	await page.keyboard.press("Escape");
	await chip(page, "Figure-9, not found in this project").click();
	await expect(peek(page)).toContainText("an ID that the agent made up");
	// Of what is not there nothing is claimed.
	await expect(peek(page)).not.toContainText("Artifact");
});

test("until Studio knows, and where it cannot tell, a link stands there", async ({
	page,
}) => {
	await holds(page);
	await open(page);
	await expect(links(page)).toHaveCount(12);
	await expect(chips(page)).toHaveCount(0);
	await looks(page, false);
	await expect(chips(page)).toHaveCount(10);
	await expect(links(page)).toHaveCount(2);
});

test("where looking fails, the links stay as they are", async ({ page }) => {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	await holds(page, 'throw new Error("nothing answers");');
	await open(page);
	await expect(links(page)).toHaveCount(12);
	await looks(page, false);
	await areTold(page);
	await expect(chips(page)).toHaveCount(0);
	await expect(links(page)).toHaveCount(12);
	await links(page).filter({ hasText: "Figure-2" }).click();
	// Its address would say nothing to a person.
	const card = page.getByRole("dialog", { name: "Link" });
	await expect(card).toHaveText("Studio cannot tell yet what this is.");
	await expect(card.getByRole("button")).toHaveCount(0);
	await page.keyboard.press("Escape");
	// Of a file it has the path.
	await links(page).filter({ hasText: "data/stems.csv" }).click();
	await expect(page.getByRole("dialog", { name: "File" })).toHaveText(
		"File, as the agent names itdata/stems.csvCopy path",
	);
	await page.keyboard.press("Escape");
	await noSignIsAlone(page);
	// One that is wider than the panel goes on in the next line.
	const wide = await prose(page).evaluate((el) => {
		el.style.width = "90px";
		return [...el.querySelectorAll("p [data-slot=prose-link]")].filter(
			(one) => one.getBoundingClientRect().width > 91,
		).length;
	});
	expect(wide).toBe(0);
	expect(errors).toEqual([]);
});

for (const [state, note, more = "path: undefined,"] of [
	["gone", "This version was not kept."],
	["missing", "It may have been moved or renamed outside Studio."],
	// Nothing could make what was known of another one true of it.
	[
		"unresolved",
		"It may be a typo, or an ID that the agent made up.",
		'within: "a.csv", facts: [{ value: "72 nt" }],',
	],
])
	test(`a chip in a reply says what became of what it names: ${state}`, async ({
		page,
	}) => {
		await holds(
			page,
			`return address.endsWith("/artifact/2") ? { ...found, ${more} state: "${state}" } : found;`,
		);
		await open(page);
		await looks(page, false);
		await chips(page).first().click();
		await expect(peek(page)).toHaveText(`Figure-2${note}`);
		await expect(peek(page).locator("dl")).toHaveCount(0);
	});

test("a path hides nothing, and says itself once", async ({ page }) => {
	await holds(
		page,
		`return address.includes("/record/RNA-012/") ? { kind: "artifact", name: "b.svg", path: "b.svg", state: "current" } :
			address.endsWith("/artifact/2") ? { ...found, path: "data/\\u202Evsc.exe" } :
			address.includes("/artifact/1") ? { ...found, name: "a.svg", path: "a.svg", state: "missing" } : found;`,
	);
	await open(page);
	await looks(page, false);
	await chips(page).first().click();
	await expect(peek(page)).toHaveText("Figure-2data/U+202Evsc.exe");
	await page.keyboard.press("Escape");
	const missing = chips(page).filter({ hasText: "file not found" });
	await missing.click();
	const note = "It may have been moved or renamed outside Studio.";
	await expect(peek(page)).toHaveText(`a.svg${note}`);
	await expect(missing).toHaveAccessibleDescription(`Artifact. ${note}`);
	await page.keyboard.press("Escape");
	// Where its name says all there is to say, there is nothing to press.
	await expect(chips(page).filter({ hasText: "b.svg" })).not.toHaveRole(
		"button",
	);
});

test("what needs a second look has an edge, and a warning its sign", async ({
	page,
}) => {
	await open(page);
	await expect(chips(page)).toHaveCount(10);
	const look = (name: string) =>
		chip(page, name).evaluate((el) => {
			const { borderTopStyle, borderTopColor } = getComputedStyle(el);
			const [icon, sign] = el.querySelectorAll("svg");
			const words = el.querySelector("em");
			return {
				edge: borderTopStyle,
				isSeen: borderTopColor !== "rgba(0, 0, 0, 0)",
				isWarning:
					words !== null && getComputedStyle(words).color === borderTopColor,
				signs: [icon, sign].filter(Boolean).length,
			};
		});
	const plain = { edge: "solid", isSeen: false, isWarning: false, signs: 1 };
	expect(await look("Figure-2")).toEqual(plain);
	expect(await look("Figure-1, older version")).toEqual({
		...plain,
		edge: "dashed",
		isSeen: true,
	});
	for (const name of [
		"RNA-002, the link says RNA-003",
		"Figure-9, not found in this project",
	])
		expect(await look(name), name).toEqual({
			edge: "solid",
			isSeen: true,
			isWarning: true,
			signs: 2,
		});
});

test("a chip stands on the line of the words, and a full stop never alone", async ({
	page,
}) => {
	await open(page);
	await expect(chips(page)).toHaveCount(10);
	const line = await baseline(page, "p");
	const letters = "[data-slot=ref-chip]";
	const near = async (one: Promise<number>, other: Promise<number>) =>
		expect(Math.abs((await one) - (await other))).toBeLessThan(0.6);
	await near(baseline(page, letters), Promise.resolve(line));
	// What a chip says of itself stands on it too, and a number in the row of one.
	await near(baseline(page, `${letters} > em`), baseline(page, letters, 4));
	await near(baseline(page, "tbody td:last-child"), baseline(page, letters, 8));
	// A line with chips is as high as one without: as many as the paragraph has, and no more.
	const lines = await prose(page)
		.locator("p")
		.first()
		.evaluate((el) => {
			const { height } = el.getBoundingClientRect();
			return height / Number.parseFloat(getComputedStyle(el).lineHeight);
		});
	expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.05);
	await noSignIsAlone(page);
});

test("whoever marks the words by hand has them as one sentence", async ({
	page,
}) => {
	await open(page);
	await expect(chips(page)).toHaveCount(10);
	// Not in every browser can a button be marked by itself.
	await expect(chips(page).first()).toHaveCSS("user-select", "text");
	const first = prose(page).locator("p").first();
	await first.click({ clickCount: 3, position: { x: 20, y: 10 } });
	expect(await page.evaluate(() => getSelection()?.toString().trimEnd())).toBe(
		"The stem that Figure-2 marks is at RNA-012:35–52, and the same hairpin RNA-014:30–37 stands in 47 records of riboswitch-set.",
	);
	// What a chip says of itself is in brackets there, as in what is copied. The page has a colour for it.
	const marked = await prose(page).evaluate((el) => {
		const all = [...el.querySelectorAll("em span")].filter((one) =>
			/^[()]$/.test(one.textContent ?? ""),
		);
		getSelection()?.selectAllChildren(el.querySelector("ul") as Element);
		return {
			said: getSelection()?.toString(),
			widths: all.map((one) => one.getBoundingClientRect().width),
		};
	});
	expect(marked.said).toContain("Figure-1 (older version) was drawn");
	expect(marked.said).toContain("neither has RNA-002 (the link says RNA-003).");
	expect(marked.widths).toEqual([0, 0, 0, 0, 0, 0]);
});

test("what is copied says what the page says, and leads nowhere that only Studio knows", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await open(page);
	await expect(chips(page)).toHaveCount(10);
	/** It is read while it is written, too, and is nothing yet then. */
	const pasted = () =>
		page.evaluate(async () => {
			try {
				const [one] = await navigator.clipboard.read();
				const read = async (type: string) => (await one.getType(type)).text();
				return [await read("text/plain"), await read("text/html")];
			} catch {
				return [];
			}
		});
	await prose(page).getByRole("button", { name: "Copy table" }).click();
	await expect
		.poll(async () => (await pasted())[0])
		.toBe(`Record\tPairs\nRNA-012\t7\n${LONG}\t5`);
	expect((await pasted())[1]).toContain(`>${LONG}</td>`);
	await region(page, "agent")
		.getByRole("button", { name: "Copy the answer" })
		.last()
		.click();
	await expect
		.poll(async () => (await pasted())[0])
		.toContain("neither has RNA-002 (the link says RNA-003).");
	for (const one of await pasted()) {
		expect(one).toContain("Figure-1 (older version) was drawn");
		expect(one).toContain("Figure-9 (not found in this project) shows");
		expect(one).toContain("RNA-012:35–52");
		expect(one).toContain(LONG);
		expect(one).toContain("https://rfam.org");
		expect(one).not.toContain("isd:");
	}
});

test("what Studio says of a link is true of it, in its tip and after a press", async ({
	page,
}) => {
	const files = [
		["plate", "file/data/plate%201.csv", "data/plate 1.csv"],
		["page", "file/https%3A%2F%2Frcsb.org%2F1ehz", "https://rcsb.org/1ehz"],
		["stretch", "file/chr1%3A100-200.bed", "chr1:100-200.bed"],
		["half", "file/GC_50%.csv", "GC_50%.csv"],
		// It reads as a place, and is the name of the file.
		["Figure-1.ai", "file/figures/Figure-1.ai", "figures/Figure-1.ai"],
	];
	const elsewhere = "The text says rcsb.org, but this leads elsewhere.";
	const others = [
		["a run", "run/3", ""],
		["rcsb.org", "run/4", elsewhere],
	];
	await agentSays(
		page,
		[...files, ...others]
			.map(([words, to]) => `[${words}](PROJECT/${to})`)
			.join(" and "),
	);
	await open(page);
	await expect(links(page)).toHaveCount(7);
	const isTold = async (
		words: string,
		tip: string,
		name: string,
		card: string,
	) => {
		const link = links(page).filter({ hasText: words });
		await link.hover();
		await expect(page.getByRole("tooltip")).toHaveText(tip);
		await link.click();
		await expect(page.getByRole("dialog", { name })).toHaveText(card);
		await page.keyboard.press("Escape");
		await page.mouse.move(10, 10);
		await expect(page.getByRole("tooltip")).toHaveCount(0);
	};
	for (const [words, , path] of files)
		await isTold(
			words,
			`File, as the agent names it${path}`,
			"File",
			`File, as the agent names it${path}Copy path`,
		);
	for (const [words, , warning] of others) {
		const says = `Studio cannot tell yet what this is.${warning}`;
		await isTold(words, says, "Link", says);
	}
});

test("a name stays on one line in a table that has no more room than its names", async ({
	page,
}) => {
	const row = (cell: string) => `| ${Array(6).fill(cell).join(" | ")} |`;
	const table = [
		row("a"),
		row("-"),
		row("[RNA-003](PROJECT/dataset/1/record/RNA-003)"),
	];
	await agentSays(page, table.join("\n"));
	await open(page);
	await expect(chips(page)).toHaveCount(6);
	for (const chip of await chips(page).all()) {
		expect((await chip.boundingBox())?.height).toBeLessThan(24);
		// The hyphen of a name is no figure of a column.
		await expect(chip).toHaveCSS("font-variant-numeric", "normal");
	}
});

test("the keyboard stays where it was when a link becomes a chip", async ({
	page,
}) => {
	// Of Figure-2 there is no more to say: its chip is no button.
	await holds(
		page,
		'return address.endsWith("/artifact/2") ? { kind: "artifact", name: "Figure-2", state: "current" } : found;',
	);
	for (const [link, name, next] of [
		[
			"RNA-002",
			"RNA-002, the link says RNA-003",
			"Figure-9, not found in this project",
		],
		["Figure-2", "", "RNA-012:35–52"],
	]) {
		await open(page);
		await links(page).filter({ hasText: link }).focus();
		await looks(page, false);
		await expect(chips(page)).toHaveCount(10);
		await expect(name ? chip(page, name) : chips(page).first()).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(chip(page, next)).toBeFocused();
		// The ring lies on the chip, and not on the letters beside it.
		await expect(chip(page, next)).toHaveCSS("outline-offset", "-2px");
	}
	// Its open card has the focus, and goes with it.
	await open(page);
	await links(page).filter({ hasText: "RNA-002" }).click();
	await expect(page.getByRole("dialog", { name: "Link" })).toBeVisible();
	await looks(page, false);
	await expect(chip(page, "RNA-002, the link says RNA-003")).toBeFocused();
	await expect(page.getByRole("dialog", { name: "Link" })).toHaveCount(0);
});

test("in a narrow panel the menu copies the same", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await open(page, {
		stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 340 } },
	});
	await expect(chips(page)).toHaveCount(10);
	await region(page, "agent")
		.getByRole("button", { name: "Turn menu" })
		.last()
		.click();
	await page.getByRole("menuitem", { name: "Copy the answer" }).click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toContain("neither has RNA-002 (the link says RNA-003).");
});
