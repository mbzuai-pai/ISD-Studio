// The viewer of sequences (src/viewers/sequence): what is shown of a FASTA file, what is found in it, and what is taken of it.
import { expect, type Page, test } from "@playwright/test";
import { contrast, parseColour, type Rgb } from "../src/design-system/colour";
import { paintsOf } from "../src/viewers/sequence/paint";
import type { Kind } from "../src/viewers/sequence/sequence";
import { DEV } from "./components-page";

test.use({
	baseURL: DEV,
	viewport: { width: 1120, height: 560 },
	permissions: ["clipboard-read", "clipboard-write"],
});

const pane = (page: Page) => page.getByRole("grid");
const field = (page: Page) => page.getByRole("textbox");
const taken = (page: Page) => page.locator("[data-slot=sequence-taken]");
const finder = (page: Page) => field(page).locator("xpath=..");
const strand = (page: Page) =>
	page.getByRole("button", { name: "Reverse complement" });
const copyTool = (page: Page) =>
	page.getByRole("button", { name: /^(?:Cop|All )/ });
const here = (page: Page) => page.getByRole("gridcell");
const clip = (page: Page) =>
	page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
const opens = async (page: Page, what: string) => {
	await page.goto(`/?sequence=${what}`);
	await expect(pane(page)).toBeVisible();
	await page.evaluate(() => document.fonts.ready);
};
/** Where a letter of a record is drawn: the positions over them say how wide one is. */
async function spot(page: Page, row: number, column: number) {
	const middles = await pane(page).evaluate((at) => {
		// A record can have as many letters: only what stands over them counts.
		const foot = at.getBoundingClientRect().top + 24;
		const all = [...at.querySelectorAll("span")].filter(
			(one) =>
				["10", "20"].includes(one.textContent ?? "") &&
				one.getBoundingClientRect().bottom <= foot,
		);
		return all.map((one) => {
			const { left, width, bottom } = one.getBoundingClientRect();
			return { n: Number(one.textContent), x: left + width / 2, y: bottom };
		});
	});
	const [ten, twenty] = middles.sort((a, b) => a.n - b.n);
	const box = await pane(page).boundingBox();
	if (!ten || !twenty || !box) throw new Error("no positions");
	return {
		x: ten.x + ((twenty.x - ten.x) / 10) * (column - 9),
		y: box.y + 24 + row * 22 + 10,
	};
}
const draws = async (
	page: Page,
	[row, column]: [number, number],
	[foot, right]: [number, number],
) => {
	const [from, to] = [
		await spot(page, row, column),
		await spot(page, foot, right),
	];
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: 4 });
	await page.mouse.up();
};
const copies = async (page: Page) => {
	await page.evaluate(() => navigator.clipboard.writeText("-"));
	await page.keyboard.press("ControlOrMeta+c");
	await expect.poll(() => clip(page)).not.toBe("-");
	return clip(page);
};

const START = "GGGAACGACUCGAGUAGAGUCGAAAA";
const END = "AAAAGAAACAACAACAACAAC";

test.describe("all records of a file", () => {
	test("each has its name, its length and its letters, and who points at a letter reads its position", async ({
		page,
	}) => {
		await opens(page, "library");
		await expect(pane(page)).toHaveAccessibleName(
			"library.fasta, 1,402 sequences",
		);
		await expect(pane(page)).toContainText("RNA-001145");
		await expect(field(page)).toHaveAccessibleName("Find in 1,402 sequences");
		const at = await spot(page, 2, 24);
		await page.mouse.move(at.x, at.y);
		await expect(pane(page).getByText("25", { exact: true })).toBeVisible();
		await page.mouse.click(at.x, at.y);
		// The scale says it, and nothing else has to.
		await expect(taken(page)).toHaveCount(0);
		await expect(here(page)).toHaveAccessibleName(/^A, 25, RNA-003\b/);
	});

	test("the keys go from letter to letter and from record to record", async ({
		page,
	}) => {
		await opens(page, "library");
		await pane(page).focus();
		await expect(here(page)).toHaveAccessibleName(/^G, 1, RNA-001\b/);
		await page.keyboard.press("ArrowDown");
		for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
		await expect(here(page)).toHaveAccessibleName("A, 4");
		await page.keyboard.press("End");
		await expect(here(page)).toHaveAccessibleName("C, 164");
		// Where the next record is shorter it ends there.
		await page.keyboard.press("ArrowUp");
		await expect(here(page)).toHaveAccessibleName("C, 145, RNA-001, 145 nt");
		// Who goes on from there is at the place again that they came from.
		await page.keyboard.press("ArrowDown");
		await expect(here(page)).toHaveAccessibleName(/^C, 164, RNA-002\b/);
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("Home");
		await expect(here(page)).toHaveAccessibleName("G, 1");
		await page.keyboard.press("ControlOrMeta+End");
		await expect(here(page)).toHaveAccessibleName(/^C, \d+, RNA-1402\b/);
		await page.keyboard.press("ControlOrMeta+Home");
		await expect(here(page)).toHaveAccessibleName(/^G, 1, RNA-001\b/);
		await page.keyboard.press("PageDown");
		await expect(here(page)).toHaveAccessibleName(/^G, 1, RNA-02\d\b/);
	});

	test("what is drawn over is taken: a part of one record is copied as its letters", async ({
		page,
	}) => {
		await opens(page, "library");
		await draws(page, [3, 3], [3, 20]);
		await expect(taken(page)).toContainText("4–21");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 18 nt");
		await expect(taken(page)).toContainText("50 % GC");
		expect(await copies(page)).toBe(START.slice(3, 21));
		await expect(copyTool(page)).toHaveAccessibleName("Copied");
		// Shift takes more of it.
		await page.keyboard.press("Shift+ArrowRight");
		await expect(taken(page)).toContainText("4–22");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 19 nt");
		await page.keyboard.press("Escape");
		await expect(taken(page)).toHaveCount(0);
		await expect(copyTool(page)).toHaveAccessibleName(
			"Copy all 1,402 sequences",
		);
	});

	test("the same columns of several records are copied with their names and places", async ({
		page,
	}) => {
		await opens(page, "library");
		await draws(page, [1, 4], [3, 9]);
		await expect(copyTool(page)).toHaveAccessibleName("Copy 3 × 6");
		const letters = START.slice(4, 10);
		expect(await copies(page)).toBe(
			`>RNA-002/5-10\n${letters}\n>RNA-003/5-10\n${letters}\n>RNA-004/5-10\n${letters}\n`,
		);
	});

	test("a description that the service cuts short ends so, also where it is copied", async ({
		page,
	}) => {
		await opens(page, "wordy");
		await pane(page).focus();
		await page.keyboard.press("ControlOrMeta+a");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 sequences");
		const [first, , second] = (await copies(page)).split("\n");
		expect(first).toBe(">short from a plate");
		expect(second).toMatch(/^>long from another plate, .{1900,}…$/);
	});

	test("a press on a name takes the record, and more with Shift or by drawing over them", async ({
		page,
	}) => {
		await opens(page, "library");
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		const nameAt = (row: number) =>
			[box.x + 40, box.y + 24 + row * 22 + 10] as const;
		await page.mouse.click(...nameAt(3));
		await expect(copyTool(page)).toHaveAccessibleName("Copy 162 nt");
		const one = await copies(page);
		expect(one.split("\n")[0]).toBe(">RNA-004 probed with 2A3");
		expect(one.split("\n").map((line) => line.length)).toEqual([
			24, 60, 60, 42, 0,
		]);
		expect(one.replaceAll("\n", "")).toContain(START);
		expect(one.trimEnd().endsWith(END)).toBe(true);
		await page.keyboard.down("Shift");
		await page.mouse.click(...nameAt(5));
		await page.keyboard.up("Shift");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 3 sequences");
		expect((await copies(page)).match(/^>.*$/gm)).toEqual([
			">RNA-004 probed with 2A3",
			">RNA-005",
			">RNA-006",
		]);
		await page.mouse.move(...nameAt(8));
		await page.mouse.down();
		await page.mouse.move(...nameAt(10), { steps: 3 });
		await page.mouse.up();
		await expect(copyTool(page)).toHaveAccessibleName("Copy 3 sequences");
		expect(await copies(page)).toContain(">RNA-011\n");
	});

	test("all of them are copied, also those that are not here", async ({
		page,
	}) => {
		await opens(page, "library");
		await copyTool(page).click();
		await expect(copyTool(page)).toHaveAccessibleName("Copied");
		const all = await clip(page);
		expect(all.match(/^>/gm)).toHaveLength(1402);
		expect(all.trimEnd().endsWith(END.slice(-10))).toBe(true);
		// A genome is too much at once, and says so before.
		await opens(page, "genome");
		await expect(copyTool(page)).toHaveAttribute("aria-disabled", "true");
		await expect(copyTool(page)).toHaveAccessibleName(
			"All 3 sequences: more than 5,000,000 letters cannot be copied at once",
		);
	});

	test("the brackets under folded ones are copied with the whole record", async ({
		page,
	}) => {
		await opens(page, "folded");
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		await page.mouse.click(box.x + 30, box.y + 24 + 10);
		const [name, letters, brackets] = (await copies(page)).split("\n");
		expect(name).toBe(">hairpins_1");
		expect(brackets).toMatch(/^\.\.\.\(+\.+\)+/);
		expect(brackets).toHaveLength(letters.length);
	});

	test("in an alignment a part says which letters of its record it has", async ({
		page,
	}) => {
		await opens(page, "aligned");
		// The second one has a gap at column 18.
		await draws(page, [0, 10], [1, 24]);
		const all = (await copies(page)).trim().split("\n");
		expect(all[0]).toMatch(/^>Ala-AGC-1\/11-2[345]$/);
		for (const [name, letters] of [all.slice(0, 2), all.slice(2)]) {
			const [from, to] = name.split("/")[1].split("-").map(Number);
			expect(letters).toHaveLength(15);
			expect(letters.replaceAll("-", "")).toHaveLength(to - from + 1);
		}
	});
});

test.describe("what is looked for", () => {
	test("letters are a motif: it is counted, and Enter goes from one to the next", async ({
		page,
	}) => {
		await opens(page, "library");
		await page.keyboard.press("ControlOrMeta+f");
		await field(page).fill("GGAUUACA");
		const finder = field(page).locator("xpath=..");
		await expect(finder).toContainText("158");
		await field(page).press("Enter");
		await expect(finder).toContainText("1/158");
		await expect(here(page)).toHaveAccessibleName(/^A, 74, RNA-005\b/);
		await expect(taken(page)).toContainText("67–74");
		await field(page).press("Enter");
		await expect(finder).toContainText("2/158");
		await expect(here(page)).toHaveAccessibleName(/^A, 74, RNA-014\b/);
		await field(page).press("Shift+Enter");
		await field(page).press("Shift+Enter");
		await expect(finder).toContainText("158/158");
		await field(page).press("Enter");
		await expect(finder).toContainText("1/158");
		await page.getByRole("button", { name: "Next" }).click();
		await expect(finder).toContainText("2/158");
		await expect(field(page)).toBeFocused();
		await field(page).press("Escape");
		await expect(field(page)).toHaveValue("");
		await expect(pane(page)).toBeFocused();
		await field(page).fill("GGAUUACAGGAUUACA");
		await expect(finder).toContainText("None");
	});

	test("it begins where somebody is", async ({ page }) => {
		await opens(page, "library");
		await field(page).fill("RNA-700:1");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/^G, 1, RNA-700\b/);
		await field(page).fill("GGAUUACA");
		await field(page).press("Enter");
		// 699 is the first after it with i % 9 = 4, counted from 0.
		await expect(here(page)).toHaveAccessibleName(/^A, 74, RNA-707\b/);
		await field(page).press("Shift+Enter");
		await expect(here(page)).toHaveAccessibleName(/^A, 74, RNA-698\b/);
	});

	test("words are a name: only those that have it stay, and back among all of them the same one is in sight", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("rna-70");
		await expect(field(page).locator("xpath=..")).toContainText("10");
		await expect(pane(page)).toContainText("RNA-709");
		await expect(pane(page)).not.toContainText("RNA-001");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "10");
		await field(page).press("Enter");
		await expect(pane(page)).toBeFocused();
		await expect(here(page)).toHaveAccessibleName(/^G, 1, RNA-700\b/);
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ControlOrMeta+f");
		await field(page).press("Escape");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "1402");
		await expect(here(page)).toHaveAccessibleName(/^G, 1, RNA-702\b/);
		await expect(pane(page)).toContainText("RNA-702");
		await field(page).fill("nobody");
		await expect(pane(page)).toContainText("Nothing found");
		await expect(field(page).locator("xpath=..")).toContainText("None");
	});

	test("Enter before the names have come is not lost", async ({ page }) => {
		await opens(page, "library&file=slow");
		await field(page).fill("RNA-70");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/^G, 1, RNA-700\b/, {
			timeout: 10_000,
		});
		await expect(pane(page)).toBeFocused();
	});

	test("of proteins a name comes first, and the same letters are one press away", async ({
		page,
	}) => {
		await opens(page, "proteins");
		await field(page).fill("csra");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "1");
		await page
			.getByRole("button", { name: "Find CSRA in the letters" })
			.click();
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "8");
		// No name has these letters, so they are looked for at once.
		await field(page).fill("KR");
		await expect(field(page).locator("xpath=..")).toContainText("4 in 3");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/^R, \d+, /);
	});

	test("where letters are in a name too, those are one press away", async ({
		page,
	}) => {
		await opens(page, "aligned");
		await field(page).fill("GCC");
		await page.getByRole("button", { name: /sequences with “GCC”$/ }).click();
		await expect(pane(page)).toContainText("Gly-GCC-3");
		await expect(pane(page)).not.toContainText("Ala-AGC-1");
	});

	test("both strands of DNA are looked through, or the one that is written", async ({
		page,
	}) => {
		await opens(page, "genome");
		await field(page).fill("chrM");
		await field(page).press("Enter");
		await expect(here(page)).toHaveCount(1);
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(
			"chrM, 16,569 bp, Homo sapiens, made up",
		);
		const finder = field(page).locator("xpath=..");
		const count = () =>
			finder
				.innerText()
				.then((text) => Number(/(\d+)\s*±?\s*$/.exec(text)?.[1]) || 0);
		await field(page).fill("GATTACA");
		await expect.poll(count).toBeGreaterThan(0);
		const both = await count();
		await page.getByRole("button", { name: "Both strands" }).click();
		await expect.poll(async () => (await count()) || both).toBeLessThan(both);
		const one = await count();
		await field(page).fill("TGTAATC");
		await expect.poll(count).toBe(both - one);
	});

	test("a place is gone to, in the record that is named with it or where somebody is", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-702: 30-52");
		await expect(
			page.getByRole("button", { name: "Go to RNA-702, 30–52" }),
		).toBeVisible();
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("30–52");
		await expect(here(page)).toHaveAccessibleName(/, 52, RNA-702\b/);
		await expect(pane(page)).toBeFocused();
		await expect(field(page)).toHaveValue("");
		await field(page).fill("150");
		await page.getByRole("button", { name: "Go to 150" }).click();
		await expect(here(page)).toHaveAccessibleName(/, 150, RNA-702\b/);
		await field(page).fill("RNA-702: 900");
		await field(page).press("Enter");
		await expect(page.getByText("RNA-702 has 161 nt.")).toBeVisible();
		await field(page).fill("RNA-9999: 3");
		await field(page).press("Enter");
		await expect(
			page.getByText("No sequence is named “RNA-9999”."),
		).toBeVisible();
	});
});

test.describe("what two readers ran into", () => {
	/** Presses on the names of these rows. */
	const names = async (page: Page, rows: readonly number[], key?: string) => {
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		if (key) await page.keyboard.down(key);
		for (const row of rows)
			await page.mouse.click(box.x + 30, box.y + 24 + row * 22 + 10);
		if (key) await page.keyboard.up(key);
	};

	test("what is framed is copied from the field too, and words that are marked there are themselves", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("GGAUURCA");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("67–74");
		await expect(field(page)).toBeFocused();
		expect(await copies(page)).toBe("GGAUUACA");
		await field(page).selectText();
		expect(await copies(page)).toBe("GGAUURCA");
	});

	test("who only stands at a letter copies the record that they stand in", async ({
		page,
	}) => {
		await opens(page, "library");
		const at = await spot(page, 2, 30);
		await page.mouse.click(at.x, at.y);
		await expect(copyTool(page)).toHaveAccessibleName("Copy RNA-003, 171 nt");
		const one = await copies(page);
		expect(one).toMatch(/^>RNA-003\n/);
		expect(one.match(/[ACGU\n]+$/)?.[0].replaceAll("\n", "")).toHaveLength(171);
		await expect(copyTool(page)).toContainText("171 nt");
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName("RNA-003, 171 nt");
		expect(await copies(page)).toMatch(/^[ACGU]{171}$/);
	});

	/** What was found ends in a tip: beside it, over its first and its last letter, there is the ground. */
	const corners = (page: Page, [a, b]: { x: number; y: number }[]) => {
		const canvas = page.locator("[data-slot=letters-drawn]");
		return canvas.evaluate(
			(one, { y, xs }) => {
				const canvas = one as HTMLCanvasElement;
				const box = canvas.getBoundingClientRect();
				const by = canvas.width / box.width;
				const ink = getComputedStyle(canvas).getPropertyValue("--ink");
				const pen = canvas.getContext("2d");
				const pixel = (x: number) => {
					const all = pen?.getImageData(
						(x - box.left) * by,
						(y - box.top) * by,
						1,
						1,
					).data;
					return `#${[...(all ?? [])]
						.slice(0, 3)
						.map((n) => n.toString(16).padStart(2, "0"))
						.join("")}`;
				};
				return xs.map((x) => pixel(x) === ink.trim());
			},
			{ y: a.y - 9.5, xs: [a.x - 3.5, b.x + 3.5] },
		);
	};

	test("each of two strands says which one it is, and a primer has one", async ({
		page,
	}) => {
		await opens(page, "primers&theme=light");
		await field(page).fill("TTAG");
		await expect(finder(page)).toContainText("9");
		await expect(
			page.getByRole("button", { name: "Both strands" }),
		).toHaveAttribute("aria-pressed", "false");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("10–13");
		await expect(strand(page)).toHaveText("(+)");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 4 nt");
		await page.getByRole("button", { name: "Both strands" }).click();
		await expect(taken(page)).toContainText("10–13");
		for (let i = 0; i < 3; i++) await field(page).press("Enter");
		await expect(taken(page)).toContainText("5–8");
		await expect(strand(page)).toHaveText("(−)");
		await field(page).press("Escape");
		await page.keyboard.press("Escape");
		const places = [
			[0, 9, 12],
			[9, 4, 7],
		] as const;
		const spots = await Promise.all(
			places.map(([row, from, to]) =>
				Promise.all([spot(page, row, from), spot(page, row, to)]),
			),
		);
		await field(page).fill("TTAG");
		await expect.poll(() => corners(page, spots[0])).toEqual([false, true]);
		await expect.poll(() => corners(page, spots[1])).toEqual([true, false]);
	});

	test("what goes on in the next line has its tip there", async ({ page }) => {
		await opens(page, "genome");
		await field(page).fill("chrM");
		await field(page).press("Enter");
		await expect(here(page)).toHaveCount(1);
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(
			"chrM, 16,569 bp, Homo sapiens, made up",
		);
		const middle = async () => {
			const box = await page
				.locator("[data-slot=letters-taken] path")
				.first()
				.boundingBox();
			if (!box) throw new Error("nothing is taken");
			// It is the line under the letter.
			return { x: box.x + box.width / 2, y: box.y - 8 };
		};
		const spots: { x: number; y: number }[] = [];
		await page.keyboard.press("End");
		for (const key of ["ArrowLeft", "ArrowRight", "ArrowRight", "ArrowRight"]) {
			await page.keyboard.press(key);
			await page.waitForTimeout(50);
			spots.push(await middle());
		}
		const [, end, begin, last] = spots;
		expect(begin.y).toBeGreaterThan(end.y + 10);
		// Seven letters of that line, and two of the next one.
		for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+ArrowLeft");
		const letters = await copies(page);
		expect(letters).toMatch(/^[ACGT]{9}$/i);
		await page.keyboard.press("Escape");
		await field(page).fill(letters);
		await expect(finder(page)).toContainText("1");
		await expect
			.poll(() => corners(page, [spots[0], end]))
			.toEqual([false, false]);
		await expect
			.poll(() => corners(page, [begin, last]))
			.toEqual([false, true]);
	});

	test("quick presses go one place each, and back is back", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("GGAUUACA");
		await expect(finder(page)).toContainText("158");
		await field(page).evaluate((at) => {
			for (let i = 0; i < 5; i++)
				at.dispatchEvent(
					new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
				);
		});
		await expect(finder(page)).toContainText("5/158");
		// In a large file, where not all of them are known.
		await opens(page, "genome&file=slow");
		await field(page).fill("chr2: 100,000,000");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 100,000,000, chr2\b/);
		await field(page).fill("GATTACA");
		const at = async () => {
			const [place] = (await taken(page).textContent())?.match(/[\d,]+–/) ?? [];
			return Number(place?.replace("–", "").replaceAll(",", ""));
		};
		const presses = (keys: readonly boolean[]) =>
			field(page).evaluate((at, keys) => {
				for (const shiftKey of keys)
					at.dispatchEvent(
						new KeyboardEvent("keydown", {
							key: "Enter",
							shiftKey,
							bubbles: true,
						}),
					);
			}, keys);
		// One at a time, each after the one before has come.
		const places: number[] = [];
		for (let i = 0; i < 3; i++) {
			await presses([false]);
			await expect
				.poll(at, { timeout: 20_000 })
				.toBeGreaterThan(places.at(-1) ?? 100_000_000);
			places.push(await at());
		}
		await presses([true, true]);
		await expect.poll(at, { timeout: 20_000 }).toBe(places[0]);
		await presses([false, false, true, false]);
		await expect.poll(at, { timeout: 20_000 }).toBe(places[2]);
	});

	test("a place that somebody has taken is where the next step begins", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("GGAUUACA");
		for (let i = 0; i < 4; i++) await field(page).press("Enter");
		await expect(finder(page)).toContainText("4/158");
		// Rows 1 to 3 are in sight again, and a letter of the first one is taken.
		await field(page).press("ArrowDown");
		await page.keyboard.press("ControlOrMeta+ArrowUp");
		await expect(here(page)).toHaveAccessibleName(/, RNA-001\b/);
		await field(page).press("Enter");
		await expect(finder(page)).toContainText("1/158");
	});

	test("from a find in a large file it is on to the next one at once, and not through all of the file", async ({
		page,
	}) => {
		await opens(page, "genome");
		await field(page).fill("chr2: 100,000,000");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 100,000,000, chr2\b/);
		await field(page).fill("GATTACA");
		await field(page).press("Enter");
		const at = async () =>
			(await taken(page).textContent())?.match(/[\d,]+–/)?.[0];
		await expect.poll(at).toMatch(/^100,0/);
		const first = await at();
		// It is opened with what was found, and the place is taken in it.
		await field(page).press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(/^chr2, /);
		await expect.poll(at).toBe(first);
		await field(page).press("Enter");
		await expect.poll(at).not.toBe(first);
		await field(page).press("Shift+Enter");
		await expect.poll(at).toBe(first);
		// Backwards it is looked through up to where somebody is.
		const ends = await page.evaluate(() =>
			window.sequenceDev?.sought.flatMap(({ until }) => until ?? []),
		);
		expect(ends?.length).toBeGreaterThan(0);
		for (const end of ends ?? []) expect(end).toMatch(/^2:1000\d{5}$/);
	});

	test("Mod+G goes on from the letters too", async ({ page }) => {
		await opens(page, "library");
		await field(page).fill("GGAUUACA");
		await field(page).press("Enter");
		await expect(finder(page)).toContainText("1/158");
		await field(page).press("ArrowDown");
		await expect(pane(page)).toBeFocused();
		await page.keyboard.press("ControlOrMeta+g");
		await expect(finder(page)).toContainText("2/158");
		await page.keyboard.press("ControlOrMeta+Shift+g");
		await expect(finder(page)).toContainText("1/158");
	});

	test("a motif is taken as it is pasted, and one that is too long is not cut", async ({
		page,
	}) => {
		await opens(page, "library");
		for (const words of ["GGA UUA CA", "5'-GGAUUACA-3'", "ggauuaca"]) {
			await field(page).fill(words);
			await expect(finder(page), words).toContainText("158");
			await field(page).fill("");
		}
		await field(page).fill("GGAUUACA".repeat(700));
		await expect(finder(page)).toContainText("Too long");
		await field(page).press("Enter");
		await expect(
			page.getByText(
				"Up to 5,000 letters can be looked for at once, and these are 5,600.",
			),
		).toBeVisible();
		// Nobody has typed for longer than it takes to begin.
		await page.waitForTimeout(400);
		const asked = await page.evaluate(() =>
			Math.max(
				...(window.sequenceDev?.sought.map(({ what }) => what.length) ?? []),
			),
		);
		expect(asked).toBe(8);
	});

	test("letters that are not known are found as they are written, each run once", async ({
		page,
	}) => {
		await opens(page, "odd");
		await field(page).fill("N");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("7–10");
		await expect(finder(page)).toContainText("1/1");
		await opens(page, "genome");
		await field(page).fill("NNN");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("1–10,000");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 10,000 bp");
	});

	test("what is written behind the names is looked through, and is why they are here", async ({
		page,
	}) => {
		await opens(page, "library");
		await expect(pane(page)).not.toContainText("probed");
		await field(page).fill("with 2a3");
		await expect(finder(page)).toContainText("468");
		await expect(pane(page)).toContainText("RNA-001probed with 2A3");
		await opens(page, "proteins");
		// Letters of residues all the same: in no name, but behind them all.
		await field(page).fill("bind");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "8");
		await field(page).fill("of Escherichia");
		await expect(finder(page)).toContainText("8");
	});

	test("a place on the scale is that of all records", async ({ page }) => {
		await opens(page, "aligned");
		const [from, to] = [await spot(page, 0, 24), await spot(page, 0, 34)];
		await page.mouse.move(from.x, from.y - 22);
		await page.mouse.down();
		await page.mouse.move(to.x, to.y - 22, { steps: 4 });
		await page.mouse.up();
		await expect(taken(page)).toContainText("25–35");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 64 × 11");
		const lines = (await copies(page)).trim().split("\n");
		expect(lines).toHaveLength(128);
		expect(lines.every((line, i) => i % 2 === 0 || line.length === 11)).toBe(
			true,
		);
		// And the same of all that are taken, where a place is written.
		await page.keyboard.press("ControlOrMeta+a");
		await field(page).fill("40-52");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("40–52");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 64 × 13");
	});

	test("a block is as wide as it is drawn, also over a record that ends before", async ({
		page,
	}) => {
		await opens(page, "odd");
		await draws(page, [1, 3], [2, 18]);
		await expect(taken(page)).toContainText("4–19");
		await page.keyboard.press("Escape");
		await page.mouse.move(0, 0);
		await draws(page, [1, 3], [5, 18]);
		await expect(taken(page)).toContainText("4–19");
		// By itself a record has no letters behind its last one.
		await page.keyboard.press("Escape");
		await page.mouse.move(0, 0);
		await draws(page, [2, 3], [2, 18]);
		await expect(taken(page)).toContainText("4–17");
	});

	test("the brackets that are framed are copied", async ({ page }) => {
		await opens(page, "folded");
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		const [from, to] = [await spot(page, 0, 3), await spot(page, 0, 12)];
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move(to.x, from.y, { steps: 3 });
		await page.mouse.up();
		await expect(taken(page)).toContainText("4–13");
		expect(await copies(page)).toMatch(/^[ACGU]{10}\n[().]{10}$/);
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(/^hairpins_1, /);
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await expect(pane(page)).toHaveAccessibleName(/24 sequences$/);
		// And those of a block.
		const foot = await spot(page, 0, 12);
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move(foot.x, from.y + 39, { steps: 3 });
		await page.mouse.up();
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 × 10");
		expect(await copies(page)).toMatch(
			/^(?:>hairpins_\d\/4-13\n[ACGU]{10}\n[().]{10}\n){2}$/,
		);
		await page.keyboard.press("ControlOrMeta+ArrowUp");
		await page.keyboard.press("Enter");
		await page.keyboard.press("ControlOrMeta+a");
		const [letters, brackets, ...more] = (await copies(page)).split("\n");
		expect(more).toEqual([]);
		expect(brackets).toMatch(/^[().]+$/);
		expect(brackets).toHaveLength(letters.length);
	});

	test("records are taken one by one with Mod", async ({ page }) => {
		await opens(page, "library");
		await names(page, [1]);
		await names(page, [2, 5], "ControlOrMeta");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 3 sequences");
		const named = async () =>
			(await copies(page)).match(/^>\S+/gm)?.map((name) => name.slice(1));
		expect(await named()).toEqual(["RNA-002", "RNA-003", "RNA-006"]);
		await names(page, [2], "ControlOrMeta");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 sequences");
		expect(await named()).toEqual(["RNA-002", "RNA-006"]);
		await names(page, [1, 5], "ControlOrMeta");
		await expect(copyTool(page)).toHaveAccessibleName(
			"Copy all 1,402 sequences",
		);
	});

	test("who looked for a name and gave up is where they were", async ({
		page,
	}) => {
		await opens(page, "library");
		await pane(page).hover();
		await page.mouse.wheel(0, 9_000);
		await expect(pane(page)).toContainText("RNA-415");
		await field(page).fill("rna-01");
		await expect(pane(page)).toContainText("RNA-011");
		await field(page).press("Escape");
		await expect(pane(page)).toContainText("RNA-415");
		await expect(
			page.getByRole("button", { name: "Back to where you were" }),
		).toHaveCount(0);
	});

	test("there is a way back from what was found", async ({ page }) => {
		await opens(page, "library");
		const back = page.getByRole("button", { name: "Back to where you were" });
		await field(page).fill("RNA-700:5");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/^A, 5, RNA-700\b/);
		await back.click();
		await expect(pane(page)).toContainText("RNA-001");
		await expect(back).toHaveCount(0);
		await expect(pane(page)).toBeFocused();
		await field(page).fill("RNA-700:5");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/^A, 5, RNA-700\b/);
		await page.keyboard.press("ControlOrMeta+[");
		await expect(pane(page)).toContainText("RNA-001");
		// Who goes through them comes back to where they began.
		await field(page).fill("RNA-300:1");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/^G, 1, RNA-300\b/);
		await page.keyboard.press("ControlOrMeta+[");
		await field(page).fill("GGAUUACA");
		for (let i = 0; i < 9; i++) await field(page).press("Enter");
		await expect(finder(page)).toContainText("9/158");
		await expect(back).toBeVisible();
		// Who passes by the place is there, and it is still the way back.
		for (let i = 0; i < 8; i++) await field(page).press("Shift+Enter");
		await expect(finder(page)).toContainText("1/158");
		await expect(back).toHaveCount(0);
		for (let i = 0; i < 8; i++) await field(page).press("Enter");
		await expect(back).toBeVisible();
		await back.click();
		await expect(pane(page)).toContainText("RNA-001");
		// Who goes back by themselves needs none.
		await field(page).fill("RNA-700:5");
		await field(page).press("Enter");
		await expect(back).toBeVisible();
		await page.keyboard.press("ControlOrMeta+ArrowUp");
		await expect(pane(page)).toContainText("RNA-001");
		await expect(back).toHaveCount(0);
		await pane(page).hover();
		await page.mouse.wheel(0, 9_000);
		await expect(pane(page)).toContainText("RNA-415");
		await expect(back).toHaveCount(0);
	});

	test("a name is opened at its beginning, and left to where somebody was", async ({
		page,
	}) => {
		await opens(page, "genome");
		await field(page).fill("chr2: 100,000,001");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 100,000,001, chr2\b/);
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		await page.mouse.dblclick(box.x + 30, box.y + 24 + 2 * 22 + 10);
		await expect(pane(page)).toHaveAccessibleName(
			"chrM, 16,569 bp, Homo sapiens, made up",
		);
		await expect(pane(page)).toContainText(/^1\s*91/);
		await page.getByRole("button", { name: "chrM, back to the list" }).click();
		await expect(pane(page)).toContainText("100,000,0");
		await expect(taken(page)).not.toContainText("16,569");
	});

	test("Enter goes to the place that is offered, and a name is one press away", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("57");
		await expect(page.getByRole("button", { name: "Go to 57" })).toBeVisible();
		await page.getByRole("button", { name: "24 sequences with “57”" }).click();
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "24");
		await field(page).fill("");
		await field(page).fill("57");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 57, RNA-001\b/);
		// A record can be called so, and then it is meant.
		await opens(page, "odd");
		await field(page).fill("12");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "2");
		// The first record has six letters, and the second one such a place.
		await page.getByRole("button", { name: "Go to 12" }).click();
		await expect(here(page)).toHaveAccessibleName(/^U, 12, same\b/);
		// No record is as long as that, and some have it in their names.
		await opens(page, "library");
		await field(page).fill("900");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "1");
		await expect(page.getByRole("button", { name: /^Go to/ })).toHaveCount(0);
		await opens(page, "genome");
		await field(page).fill("300,000,000");
		await expect(finder(page)).toContainText("Only 248,956,422 bp");
		await expect(page.getByRole("button", { name: /^Go to/ })).toHaveCount(0);
		await field(page).fill("2,750,001 to 2,750,060");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("2,750,001–2,750,060");
	});

	test("a press on the count is one of the field", async ({ page }) => {
		await opens(page, "library");
		await field(page).fill("GGAUUACA");
		await field(page).press("Enter");
		const count = await finder(page).getByText("1/158").boundingBox();
		if (!count) throw new Error("no count");
		await pane(page).focus();
		await page.mouse.click(count.x + 5, count.y + 5);
		await expect(field(page)).toBeFocused();
	});

	test("lines say where they begin, whatever the pointer is on, and who rests on a letter reads its place", async ({
		page,
	}) => {
		await opens(page, "one");
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		const before = await pane(page).innerText();
		expect(before).toMatch(/^1\s+91\s/);
		const tip = page.locator("[data-slot=letters-pointed]");
		await page.mouse.move(box.x + 300, box.y + 26 * 2 + 10);
		await expect(tip).toHaveText(/^2\d\d$/);
		const letter = Number(await tip.innerText());
		expect(await pane(page).innerText()).toBe(before);
		await page.mouse.down();
		await page.mouse.up();
		await expect(taken(page)).toHaveText(String(letter));
	});

	test("all rows of an alignment are seen at once, each with its own name", async ({
		page,
	}) => {
		await opens(page, "aligned");
		await page.getByRole("button", { name: "Zoom out" }).click();
		const box = await pane(page).boundingBox();
		/** The names that there is room for. */
		const names = () =>
			pane(page)
				.getByText(/^\w{3}-[ACGU]{3}-\d+$/)
				.evaluateAll((all) =>
					all
						.map((one) => {
							const { top, bottom } = one.getBoundingClientRect();
							return { name: one.textContent ?? "", top, bottom };
						})
						.sort((a, b) => a.top - b.top),
				);
		const areApart = (all: { top: number; bottom: number }[]) =>
			all.every(({ top }, i) => i === 0 || top >= all[i - 1].bottom - 1);
		const all = await names();
		const last = all.at(-1);
		if (!box || !last) throw new Error("no rows");
		expect(Number(last.name.split("-")[2])).toBeGreaterThan(60);
		// None is cut, and none lies over another.
		expect(all[0].top).toBeGreaterThanOrEqual(box.y + 24);
		expect(areApart(all)).toBe(true);
		expect(last.bottom).toBeLessThanOrEqual(box.y + box.height);
		const tip = page.locator("[data-slot=letters-pointed]");
		await page.mouse.move(box.x + 200, (last.top + last.bottom) / 2);
		await expect(tip).toContainText(last.name);
		// That of a row between two others takes their place.
		await page.mouse.move(box.x + 200, (last.top + last.bottom) / 2 - 6);
		await expect(tip).not.toContainText(last.name);
		const isNew = ({ name }: { name: string }) =>
			all.every((one) => one.name !== name);
		await expect.poll(async () => (await names()).filter(isNew).length).toBe(1);
		const now = await names();
		expect(now.map(({ name }) => name)).not.toContain(last.name);
		expect(areApart(now)).toBe(true);
		// Rows for which there is room are as high as before.
		await opens(page, "genome");
		await page.getByRole("button", { name: "Zoom out" }).click();
		for (const name of ["chr1", "chr2", "chrM"]) {
			const own = await pane(page)
				.getByText(name, { exact: true })
				.boundingBox();
			if (!own) throw new Error("no name");
			await page.mouse.move(box.x + 200, own.y + own.height / 2);
			await expect(tip).toContainText(name);
		}
	});

	test("what is found is the brightest where only colours are left", async ({
		page,
	}) => {
		await opens(page, "library&theme=dark");
		await page.getByRole("button", { name: "Zoom out" }).click();
		await field(page).fill("GGAUUACA");
		await expect(finder(page)).toContainText("158");
		const bright = () =>
			page.locator("[data-slot=letters-drawn]").evaluate((one) => {
				const canvas = one as HTMLCanvasElement;
				const data =
					canvas
						.getContext("2d")
						?.getImageData(0, 0, canvas.width, canvas.height).data ?? [];
				const warning = getComputedStyle(canvas)
					.getPropertyValue("--warning")
					.trim();
				let [found, others] = [0, 0];
				for (let i = 0; i < data.length; i += 4) {
					const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
					const colour = `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
					if (colour === warning) found++;
					else if (r + g + b > 300) others++;
				}
				return { isFound: found > 100, others };
			});
		await expect.poll(bright).toEqual({ isFound: true, others: 0 });
	});

	test("the share of G and C is told of what is not in sight too", async ({
		page,
	}) => {
		await opens(page, "genome");
		await field(page).fill("chr2:100,000,001-100,050,000");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText(/^\d\d % GC/);
		await expect(copyTool(page)).toHaveAccessibleName("Copy 50,000 bp");
	});
});

test.describe("one record by itself", () => {
	test("it is opened where somebody pressed, in lines, and left to the same place", async ({
		page,
	}) => {
		await opens(page, "library");
		const at = await spot(page, 6, 30);
		await page.mouse.dblclick(at.x, at.y);
		await expect(pane(page)).toHaveAccessibleName(
			"RNA-007, 168 nt, probed with 2A3",
		);
		await expect(taken(page)).toHaveText("31");
		await expect(field(page)).toHaveAccessibleName("Find in 168 nt");
		await expect(pane(page)).toBeFocused();
		await page.keyboard.press("ArrowRight");
		await expect(here(page)).toHaveAccessibleName("A, 32");
		await page
			.getByRole("button", { name: "RNA-007, back to the list" })
			.click();
		await expect(pane(page)).toHaveAccessibleName(
			"library.fasta, 1,402 sequences",
		);
		await expect(here(page)).toHaveAccessibleName(/^A, 32, RNA-007\b/);
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(
			"RNA-007, 168 nt, probed with 2A3",
		);
		await page.keyboard.press("Escape");
		await expect(taken(page)).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(pane(page)).toHaveAccessibleName(
			"library.fasta, 1,402 sequences",
		);
		await expect(pane(page)).toBeFocused();
	});

	test("a motif goes along, and is looked for in this one only", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("GGAUUACA");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("67–74");
		await field(page).press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName("RNA-005, 157 nt");
		await expect(field(page)).toHaveValue("GGAUUACA");
		await expect(field(page).locator("xpath=..")).toContainText("1/1");
		await expect(taken(page)).toContainText("67–74");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await expect(field(page).locator("xpath=..")).toContainText("158");
	});

	test("the only one of a file is opened at once, and its lines fit the pane", async ({
		page,
	}) => {
		await opens(page, "one");
		await expect(pane(page)).toHaveAccessibleName(
			"16S, 1,542 nt, ribosomal RNA, made up",
		);
		await expect(page.getByRole("button", { name: /back/ })).toHaveCount(0);
		await expect(pane(page)).toContainText("91");
		await field(page).fill("700");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 700$/);
		// Down goes to the same place in the next line.
		await page.keyboard.press("ArrowDown");
		await expect(here(page)).toHaveAccessibleName(/, 790$/);
		await page.keyboard.press("Home");
		await expect(here(page)).toHaveAccessibleName(/, 721$/);
		await page.keyboard.press("End");
		await expect(here(page)).toHaveAccessibleName(/, 810$/);
		await page.keyboard.press("ControlOrMeta+a");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 1,542 nt");
		const all = await copies(page);
		expect(all).toMatch(/^[ACGU]{1542}$/);
		await page.keyboard.press("Escape");
		await expect(copyTool(page)).toHaveAccessibleName("Copy all 1,542 nt");
	});

	test("in a pane of another width the same letters are in sight", async ({
		page,
	}) => {
		await opens(page, "genome");
		await field(page).fill("chrM");
		await field(page).press("Enter");
		await expect(here(page)).toHaveCount(1);
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(
			"chrM, 16,569 bp, Homo sapiens, made up",
		);
		await pane(page).hover();
		await page.mouse.wheel(0, 2600);
		/** The positions at which the lines in sight begin. */
		const lines = async () =>
			(await pane(page).innerText())
				.split("\n")
				.filter((text) => /^[\d,]+$/.test(text))
				.map((text) => Number(text.replaceAll(",", "")));
		await expect.poll(async () => (await lines())[1]).toBeGreaterThan(8_000);
		const [before, next] = await lines();
		expect(next - before).toBe(90);
		await page.setViewportSize({ width: 620, height: 560 });
		await expect
			.poll(async () => {
				const [first, second] = await lines();
				return second - first;
			})
			.toBe(40);
		const [first] = await lines();
		expect(before - first).toBeGreaterThanOrEqual(0);
		expect(before - first).toBeLessThan(40);
	});

	test("a genome is gone through from where somebody is, and before it", async ({
		page,
	}) => {
		await opens(page, "genome");
		await field(page).fill("chr2: 100,000,000");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 100,000,000, chr2\b/);
		await field(page).fill("GAATTC");
		await field(page).press("Enter");
		const at = async () =>
			Number(
				(await taken(page).innerText())
					.split("\n")
					.at(-1)
					?.split("–")[0]
					.replaceAll(",", ""),
			);
		await expect.poll(at).toBeGreaterThan(100_000_000);
		const first = await at();
		expect(first).toBeLessThan(100_030_000);
		await field(page).press("Enter");
		await expect.poll(at).toBeGreaterThan(first);
		await field(page).press("Shift+Enter");
		await expect.poll(at).toBe(first);
		await field(page).press("Shift+Enter");
		await expect.poll(at).toBeLessThan(100_000_000);
		expect(await at()).toBeGreaterThan(99_970_000);
	});
});

test.describe("how large it is", () => {
	test("all letters of the records are seen at once, and back to where they can be read", async ({
		page,
	}) => {
		await opens(page, "library");
		await page.getByRole("button", { name: "Zoom out" }).click();
		await expect(pane(page).getByText("180", { exact: true })).toBeVisible();
		const tip = page.locator("[data-slot=letters-pointed]");
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		await page.mouse.move(box.x + 300, box.y + 200);
		await expect(tip).toContainText(/RNA-\d+\s*\d+\s*[ACGU]/);
		const said = (await tip.innerText()).split("\n").filter(Boolean);
		// Nearer under the pointer is the same letter.
		for (let i = 0; i < 30; i++) {
			if ((await tip.count()) === 0) break;
			await page.keyboard.down("Control");
			await page.mouse.wheel(0, -60);
			await page.keyboard.up("Control");
			await page.waitForTimeout(30);
		}
		await expect(tip).toHaveCount(0);
		await page.mouse.down();
		await page.mouse.up();
		await expect(here(page)).toHaveAccessibleName(
			new RegExp(`^${said[2]}, ${said[1]}, ${said[0]}\\b`),
		);
	});

	test("the keys do the same", async ({ page }) => {
		await opens(page, "library");
		await pane(page).focus();
		await expect(here(page)).toHaveCount(1);
		await page.keyboard.press("0");
		await expect(
			page.getByRole("button", { name: "Zoom to the letters" }),
		).toBeVisible();
		for (let i = 0; i < 8; i++) await page.keyboard.press("+");
		await expect(page.getByRole("button", { name: "Zoom out" })).toBeVisible();
		await page.getByRole("button", { name: "Zoom out" }).click();
		await page.getByRole("button", { name: "Zoom to the letters" }).click();
		await expect(page.getByRole("button", { name: "Zoom out" })).toBeVisible();
	});
});

test.describe("a file that is not as it was", () => {
	test("in another version the same record is open, and what is looked for stays", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-012");
		await field(page).press("Enter");
		await expect(here(page)).toHaveCount(1);
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName("RNA-012, 163 nt");
		await page.evaluate(() => {
			if (window.sequenceDev) window.sequenceDev.version = 2;
		});
		await field(page).fill("GGGAAC");
		await expect(
			page.getByText("The file has changed: these are its sequences now."),
		).toBeVisible();
		await expect(pane(page)).toHaveAccessibleName("RNA-012, 163 nt");
		await expect(field(page)).toHaveValue("GGGAAC");
		await expect(field(page).locator("xpath=..")).toContainText("1");
	});

	test("one that cannot be read says so, and can be tried again", async ({
		page,
	}) => {
		await page.goto("/?sequence=library&file=refused");
		await expect(
			page.getByText("The file is missing or cannot be read.").first(),
		).toBeVisible();
		await page.evaluate(() => {
			if (window.sequenceDev) window.sequenceDev.fails = false;
		});
	});

	test("letters that do not come say so in their place, and come when they are asked for again", async ({
		page,
	}) => {
		await opens(page, "library");
		await page.evaluate(() => {
			if (window.sequenceDev) window.sequenceDev.fails = true;
		});
		await pane(page).hover();
		await page.mouse.wheel(0, 9_000);
		await expect(
			page.getByText("The file is missing or cannot be read.").first(),
		).toBeVisible();
		await page.evaluate(() => {
			if (window.sequenceDev) window.sequenceDev.fails = false;
		});
		await page.getByRole("button", { name: "Read it again" }).click();
		await expect(pane(page)).toContainText(/RNA-4\d\d/);
	});
});

test.describe("how it looks", () => {
	const colours = async (page: Page, theme: string) => {
		await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
		return page.evaluate(() => {
			const style = getComputedStyle(document.documentElement);
			const of = (name: string) => style.getPropertyValue(name);
			return {
				ink: of("--ink"),
				chalk: of("--chalk"),
				quiet: of("--quiet"),
				found: of("--found"),
				on: of("--found-on"),
			};
		});
	};
	const unpacked = (colour: number): Rgb => [
		colour & 255,
		(colour >> 8) & 255,
		(colour >> 16) & 255,
	];
	for (const theme of ["dark", "light"] as const)
		test(`letters can be read on what is behind them, in the ${theme} theme`, async ({
			page,
		}) => {
			await opens(page, `library&theme=${theme}`);
			const { ink, chalk, quiet } = await colours(page, theme);
			for (const kind of ["rna", "protein"] as Kind[]) {
				const paints = paintsOf(kind, theme, parseColour(ink).rgb);
				for (const state of ["tints", "taken", "faint"] as const)
					for (const letter of kind === "rna" ? "ACGUacgu" : "AFSKDG") {
						const ground = paints[state][letter.charCodeAt(0)];
						const on = letter >= "a" && state !== "taken" ? quiet : chalk;
						expect(
							contrast(parseColour(on).rgb, unpacked(ground)),
							`${letter} ${state}`,
						).toBeGreaterThan(4.5);
					}
			}
		});

	test("each letter has its colour, what is found is marked, and the others step back", async ({
		page,
	}) => {
		await opens(page, "library&theme=light");
		const { ink } = await colours(page, "light");
		const { tints, faint } = paintsOf("rna", "light", parseColour(ink).rgb);
		const canvas = page.locator("[data-slot=letters-drawn]");
		/** At the upper edge of a letter, where no letter is. */
		const groundAt = async (row: number, column: number) => {
			const at = await spot(page, row, column);
			return canvas.evaluate(
				(one, { x, y }) => {
					const canvas = one as HTMLCanvasElement;
					const box = canvas.getBoundingClientRect();
					const by = canvas.width / box.width;
					const [r, g, b] =
						canvas
							.getContext("2d")
							?.getImageData((x - box.left) * by, (y - box.top) * by, 1, 1)
							.data ?? [];
					return [r, g, b].join();
				},
				{ x: at.x, y: at.y - 8.5 },
			);
		};
		const paintOf = (paints: Uint32Array, letter: string) =>
			unpacked(paints[letter.charCodeAt(0)]).join();
		for (const column of [0, 3, 5, 9])
			await expect
				.poll(() => groundAt(4, column))
				.toBe(paintOf(tints, START[column]));
		await field(page).fill("GGAUUACA");
		await expect.poll(() => groundAt(4, 0)).toBe(paintOf(faint, START[0]));
		const marked = await groundAt(4, 70);
		expect(marked).toBe(await groundAt(4, 73));
		expect(marked).not.toBe(await groundAt(4, 75));
		await field(page).press("Enter");
		await expect.poll(() => groundAt(4, 70)).not.toBe(marked);
	});

	test("a long name is told in full beside it, with what else is written there", async ({
		page,
	}) => {
		await opens(page, "odd");
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		const tip = page.locator("[data-slot=letters-named]");
		await page.mouse.move(box.x + 40, box.y + 24 + 4 * 22 + 10);
		await expect(tip).toContainText("|ref|NM_000546.6|len=2512");
		await page.mouse.move(box.x + 40, box.y + 24 + 22 + 10);
		await expect(tip).toContainText("the first of two with this name");
		await page.mouse.move(box.x + 400, box.y + 24 + 22 + 10);
		await expect(tip).toHaveCount(0);
	});

	test("nothing is cut or covered in a narrow pane", async ({ page }) => {
		await opens(page, "library&width=420&height=500");
		const section = page.getByRole("region", { name: "Sequences" });
		const box = await section.boundingBox();
		if (!box) throw new Error("no viewer");
		for (const part of [field(page), copyTool(page), pane(page)]) {
			const own = await part.boundingBox();
			expect(own?.x).toBeGreaterThanOrEqual(box.x);
			expect((own?.x ?? 0) + (own?.width ?? 0)).toBeLessThanOrEqual(
				box.x + box.width,
			);
		}
	});

	test("in a narrow pane a place is whole, and there are all of the steps", async ({
		page,
	}) => {
		await opens(page, "genome&width=420&height=500");
		await field(page).fill("chr2:100,000,001-100,000,020");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("100,000,001–100,000,020");
		const section = await page
			.getByRole("region", { name: "Sequences" })
			.boundingBox();
		const isIn = async () => {
			const own = await taken(page).boundingBox();
			if (!own || !section) throw new Error("no place");
			const isCut = await taken(page).evaluate(
				(at) => at.scrollWidth > at.clientWidth,
			);
			return (
				!isCut &&
				own.x >= section.x &&
				own.x + own.width <= section.x + section.width
			);
		};
		expect(await isIn()).toBe(true);
		await expect(copyTool(page)).toContainText("20 bp");
		await page.keyboard.press("Enter");
		await field(page).fill("GATTACA");
		await field(page).press("Enter");
		await expect(strand(page)).toBeVisible();
		expect(await isIn()).toBe(true);
		for (const name of ["Previous", "Next", "Both strands"])
			await expect(page.getByRole("button", { name })).toBeVisible();
	});

	test("what stands in the bar never lies on something else, and never moves while somebody types", async ({
		page,
	}) => {
		for (const width of [1100, 820, 700, 600, 420]) {
			await opens(page, `genome&width=${width}&height=500`);
			await field(page).fill("chr2:100,000,001-100,000,020");
			await field(page).press("Enter");
			await expect(taken(page)).toContainText("100,000,001–100,000,020");
			await page.keyboard.press("Enter");
			await expect(pane(page)).toHaveAccessibleName(
				"chr2, 242,193,529 bp, Homo sapiens, made up",
			);
			await expect(copyTool(page)).toContainText("20 bp");
			const at = () =>
				page.getByRole("region", { name: "Sequences" }).evaluate((region) => {
					const [bar] = region.children;
					const boxes = [
						...bar.querySelectorAll(
							"button:not(:has(~ input ~ *)), p > span, span.truncate, input",
						),
					]
						.filter((one) => !one.closest("span.absolute"))
						.map((one) => one.getBoundingClientRect())
						.filter(({ width }) => width > 0);
					const lies = boxes.flatMap((a, i) =>
						boxes.slice(i + 1).filter(
							(b) =>
								a.left < b.right - 1 &&
								b.left < a.right - 1 &&
								a.top < b.bottom - 1 &&
								b.top < a.bottom - 1 &&
								// The size stands in the button that copies it.
								!(b.left >= a.left && b.right <= a.right),
						),
					);
					return { n: lies.length, all: boxes.length };
				});
			expect((await at()).all, `${width}`).toBeGreaterThan(3);
			expect((await at()).n, `${width}`).toBe(0);
			const before = await copyTool(page).boundingBox();
			await field(page).fill("GATTACA");
			await expect(finder(page)).toContainText("+");
			expect(await copyTool(page).boundingBox(), `${width}`).toEqual(before);
			// What was found never lies on the words.
			await field(page).fill("999,999,999");
			await expect(finder(page)).toContainText("Only 242,193,529 bp");
			const room = await field(page).evaluate((input) => {
				const told = input.parentElement?.querySelector("span.absolute");
				const own = Number.parseFloat(getComputedStyle(input).paddingRight);
				return own - (told?.getBoundingClientRect().width ?? 0);
			});
			expect(room, `${width}`).toBeGreaterThan(0);
		}
	});
});

test.describe("what two more readers ran into", () => {
	const said = (page: Page) => page.locator("[data-slot=announcer]");
	const pastes = (page: Page, text: string) =>
		field(page).evaluate((input, text) => {
			input.focus();
			const clipboardData = new DataTransfer();
			clipboardData.setData("text/plain", text);
			const event = new ClipboardEvent("paste", {
				clipboardData,
				bubbles: true,
				cancelable: true,
			});
			// The browser writes what nobody has taken, without the ends of its lines.
			if (input.dispatchEvent(event))
				document.execCommand("insertText", false, text.replace(/\n/g, ""));
		}, text);
	/** As it is ordered: by who writes it from hand. */
	const other = (letters: string) =>
		[...letters.toUpperCase()]
			.reverse()
			.map((letter) => "TGCA"["ACGT".indexOf(letter)])
			.join("");

	test("what the other strand has is copied as that strand reads, and so is anything else with one press", async ({
		page,
	}) => {
		await opens(page, "genome");
		await field(page).fill("GATTACA");
		await field(page).press("Enter");
		const isTurned = () => strand(page).getAttribute("aria-pressed");
		await expect(strand(page)).toBeVisible();
		for (let i = 0; i < 12 && (await isTurned()) !== "true"; i++) {
			const before = await taken(page).textContent();
			await field(page).press("Enter");
			await expect(taken(page)).not.toHaveText(before ?? "");
		}
		await expect(strand(page)).toHaveText("(−)");
		expect((await copies(page)).toUpperCase()).toBe("GATTACA");
		await expect(said(page)).toContainText("7 bp, other strand copied");
		await strand(page).click();
		await expect(strand(page)).toHaveText("(+)");
		expect((await copies(page)).toUpperCase()).toBe("TGTAATC");
		// And so does a whole primer, with a name that says so.
		await opens(page, "primers");
		await pane(page).getByText("p01_fwd").click();
		await strand(page).click();
		expect(await copies(page)).toBe(
			`>p01_fwd/22-1 forward primer, 60 °C\n${other("GGGACTCGTTTAGTCTATTGGA")}\n`,
		);
		// Of letters that have no other strand there is no such thing.
		await opens(page, "proteins");
		await draws(page, [0, 2], [0, 9]);
		await expect(copyTool(page)).toHaveAccessibleName("Copy 8 aa");
		await expect(strand(page)).toHaveCount(0);
	});

	test("who looks for what only the other strand has is told so", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("UUUUCGACUCUACUCGAGUC");
		await expect(finder(page)).toContainText("None");
		await page
			.getByRole("button", { name: "1,000+ on the other strand" })
			.click();
		await expect(finder(page)).toContainText("1,402");
		await field(page).press("Enter");
		await expect(strand(page)).toHaveText("(−)");
		expect(await copies(page)).toBe("UUUUCGACUCUACUCGAGUC");
		// What neither of them has is nowhere.
		await field(page).fill("GGGGGGGGGGGGGGGGGGGGGGCCCAUAU");
		await expect(finder(page)).toContainText("None");
		await expect(
			page.getByRole("button", { name: /on the other/ }),
		).toHaveCount(0);
	});

	test("what was copied here is found here", async ({ page }) => {
		await opens(page, "library");
		await pane(page).getByText("RNA-005").click();
		const record = await copies(page);
		expect(record).toMatch(/^>RNA-005\n[ACGU\n]+\n$/);
		await pastes(page, record);
		await expect(finder(page)).toContainText("1");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(
			/^C, 157, RNA-005, 157 nt, 1 to 157, 157 nt, 47 % GC$/,
		);
		// With its brackets too, and of one that is too long by its name.
		await field(page).press("Escape");
		await pastes(page, "GGAAGAGGCU\n...(((((((");
		await expect(field(page)).toHaveValue("GGAAGAGGCU");
		await field(page).press("Escape");
		await pastes(page, `>RNA-700 a long one\n${"ACGU".repeat(1300)}\n`);
		await expect(field(page)).toHaveValue("RNA-700");
	});

	test("the name of another one leads to it, and is never taken for letters", async ({
		page,
	}) => {
		await opens(page, "genome");
		await page.keyboard.press("Tab");
		await pane(page).focus();
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(
			"chr1, 248,956,422 bp, Homo sapiens, made up",
		);
		await field(page).fill("chrM");
		await expect(
			page.getByRole("button", { name: "Go to chrM" }),
		).toBeVisible();
		await expect(finder(page)).not.toContainText(/\d|None/);
		await field(page).fill("chrM:500-16,600");
		await expect(
			page.getByRole("button", { name: "Go to chrM, 500–16,569" }),
		).toBeVisible();
		await field(page).press("Enter");
		await expect(pane(page)).toHaveAccessibleName(
			"chrM, 16,569 bp, Homo sapiens, made up",
		);
		await expect(taken(page)).toContainText("500–16,569");
		// Its own name is no other one, and one that is none is told.
		await field(page).fill("chrM");
		await page.waitForTimeout(500);
		await expect(finder(page)).not.toContainText(/\d|None/);
		await field(page).fill("chr99");
		await expect(finder(page)).toContainText("None");
		await field(page).press("Enter");
		await expect(said(page)).toContainText("None found");
	});

	test("what is nowhere in the letters and in a name is the name", async ({
		page,
	}) => {
		await opens(page, "proteins");
		await field(page).fill("bind");
		await expect(finder(page)).toContainText("8");
		await expect(pane(page)).toContainText(
			"HfqHfq, RNA-binding protein of Escherichia coli",
		);
		await expect(
			page.getByRole("button", { name: /in the letters/ }),
		).toHaveCount(0);
		await expect(said(page)).toContainText("8 sequences found");
	});

	test("the gaps of an alignment are no letters", async ({ page }) => {
		await opens(page, "aligned");
		const at = await spot(page, 1, 5);
		await page.mouse.click(at.x, at.y);
		await expect(copyTool(page)).toHaveAccessibleName("Copy Phe-GAA-2, 72 nt");
		await pane(page).getByText("Phe-GAA-2", { exact: true }).click();
		await expect(copyTool(page)).toHaveAccessibleName("Copy 72 nt");
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(
			"Phe-GAA-2, 72 nt, Saccharomyces cerevisiae",
		);
		await expect(field(page)).toHaveAccessibleName("Find in 72 nt");
	});

	test("of records that end before the block it says how many letters they are", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-001:140");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 140, RNA-001\b/);
		await page.keyboard.press("Shift+ArrowDown");
		for (let i = 0; i < 9; i++) await page.keyboard.press("Shift+ArrowRight");
		await expect(taken(page)).toContainText("140–149");
		// Six of the first one, and ten of the second.
		await expect(copyTool(page)).toHaveAccessibleName("Copy 16 nt in 2");
		const text = await copies(page);
		expect(text.replace(/>.*\n|\n/g, "")).toHaveLength(16);
		await expect(said(page)).toContainText("2 sequences, 16 nt copied");
		await page.keyboard.press("Escape");
		await page.keyboard.press("ControlOrMeta+Home");
		await draws(page, [0, 20], [1, 29]);
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 × 10");
	});

	test("a place that goes on beyond the end says where that is", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-001:140-200");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("140–145");
		await expect(page.getByText("RNA-001 has 145 nt.")).toBeVisible();
		await opens(page, "one");
		await field(page).fill("1500-1600");
		await expect(finder(page)).toContainText("Only 1,542 nt");
		await expect(
			page.getByRole("button", { name: "Go to 1,500–1,542" }),
		).toBeVisible();
		await field(page).fill("5000");
		await field(page).press("Enter");
		await expect(page.getByText("16S has 1,542 nt.")).toBeVisible();
		// One letter is nothing that could be counted.
		await field(page).fill("A");
		await page.waitForTimeout(400);
		await expect(finder(page)).not.toContainText("None");
	});

	test("who comes back from one of those that they looked for goes on with the keys", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-70");
		await expect(pane(page)).toHaveAccessibleName(
			"library.fasta, 10 sequences with “RNA-70”",
		);
		await field(page).press("Enter");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await expect(here(page)).toHaveAccessibleName(/RNA-702\b/);
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(/^RNA-702, /);
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await expect(pane(page)).toHaveAccessibleName(/10 sequences with/);
		await expect(pane(page)).toBeFocused();
		await page.waitForTimeout(400);
		await expect(pane(page)).toBeFocused();
		await expect(here(page)).toHaveAccessibleName(/RNA-702\b/);
		await page.keyboard.press("ArrowDown");
		await expect(here(page)).toHaveAccessibleName(/RNA-703\b/);
	});

	test("Mod+F takes what stands in the field, so that it is written anew", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-70");
		await field(page).press("Enter");
		await expect(pane(page)).toBeFocused();
		await page.keyboard.press("ControlOrMeta+f");
		await page.keyboard.type("RNA-9");
		await expect(field(page)).toHaveValue("RNA-9");
		await page.keyboard.press("ControlOrMeta+f");
		await page.keyboard.type("GG");
		await expect(field(page)).toHaveValue("GG");
	});

	test("who copies with the keyboard stays at the button", async ({ page }) => {
		await opens(page, "library");
		await copyTool(page).focus();
		await page.keyboard.press("Enter");
		await expect(copyTool(page)).toHaveAccessibleName("Copied");
		await expect(copyTool(page)).toBeFocused();
	});

	test("a letter that somebody is at has a line under it, and more of them a frame", async ({
		page,
	}) => {
		await opens(page, "library");
		await pane(page).focus();
		const high = async () =>
			(
				await page
					.locator("[data-slot=letters-taken] path")
					.first()
					.boundingBox()
			)?.height ?? Number.NaN;
		await expect.poll(high).toBeLessThan(5);
		await page.keyboard.press("Shift+ArrowRight");
		await expect.poll(high).toBeGreaterThan(15);
	});

	test("a place whose end is out of sight is shown whole", async ({ page }) => {
		await opens(page, "library");
		// How many letters have room, from the positions over them.
		const last = await pane(page).evaluate((at) => {
			const foot = at.getBoundingClientRect().top + 24;
			const all = [...at.querySelectorAll("span")]
				.filter((one) => one.getBoundingClientRect().bottom <= foot)
				.map((one) => Number(one.textContent?.replaceAll(",", "")));
			return Math.max(...all.filter(Number.isFinite));
		});
		await field(page).fill(`RNA-001:${last - 2}-${last + 20}`);
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(
			new RegExp(`, ${last - 2} to ${last + 20}, 23 nt, `),
		);
		const beyond = async () => {
			const frame = await page
				.locator("[data-slot=letters-taken] path")
				.first()
				.boundingBox();
			const box = await pane(page).boundingBox();
			return frame && box
				? frame.x + frame.width - box.x - box.width
				: Number.NaN;
		};
		await expect.poll(beyond).toBeLessThanOrEqual(0);
	});

	test("no position over the letters is cut at an edge", async ({ page }) => {
		await opens(page, "library");
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		await page.mouse.move(box.x + box.width / 2, box.y + 200);
		const scale = () =>
			pane(page).evaluate((at) => {
				const top = at.getBoundingClientRect().top;
				const all = [...at.querySelectorAll("span")].filter((one) => {
					const { top: y, width } = one.getBoundingClientRect();
					return width > 0 && y < top + 12;
				});
				return all.map((one) => {
					const [own, room] = [one, one.parentElement as HTMLElement].map(
						(el) => el.getBoundingClientRect(),
					);
					return {
						text: one.textContent,
						middle: own.left + own.width / 2 - room.left,
						isCut: own.left < room.left || own.right > room.right,
					};
				});
			});
		const ten = (await scale()).find(({ text }) => text === "10");
		if (!ten) throw new Error("no 10");
		// Its middle goes to just inside of the edge: half of it would be seen.
		await page.mouse.wheel(Math.round(ten.middle - 5.5), 0);
		await expect
			.poll(async () => (await scale()).map(({ text }) => text))
			.not.toContain("10");
		const now = await scale();
		expect(now.length).toBeGreaterThan(3);
		expect(now.filter(({ isCut }) => isCut)).toEqual([]);
	});

	test("who listens is told what the others see", async ({ page }) => {
		await opens(page, "library");
		await expect(said(page)).toHaveAttribute("aria-atomic", "false");
		await pane(page).focus();
		await expect(here(page)).toHaveAccessibleName("G, 1, RNA-001, 145 nt");
		// A letter that somebody is at is not taken yet.
		await expect(here(page)).not.toHaveAttribute("aria-selected");
		await page.keyboard.press("Shift+ArrowRight");
		await page.keyboard.press("Shift+ArrowRight");
		await expect(here(page)).toHaveAccessibleName(
			"G, 3, 1 to 3, 3 nt, 100 % GC",
		);
		await expect(here(page)).toHaveAttribute("aria-selected", "true");
		await page.keyboard.press("ControlOrMeta+a");
		await expect(here(page)).toHaveAccessibleName("1,402 sequences");
		await field(page).fill("GGAUUACA");
		await expect(said(page)).toContainText("158 found");
		await field(page).press("Enter");
		await expect(said(page)).toContainText("1 of 158, RNA-005, 67 to 74");
		await field(page).fill("GGAUUACAGGAUUACA");
		await expect(said(page)).toContainText("None found");
		await field(page).fill("no such name");
		await expect(finder(page)).toContainText("None");
		await expect(said(page).getByText("None found")).toHaveCount(2);
		// Of one that is far away too.
		await field(page).fill("UUUUAAUUUU");
		await field(page).press("Enter");
		await expect(said(page)).toContainText(/1 of \d+, RNA-\d+, \d+ to \d+/);
		await opens(page, "aligned");
		await field(page).fill("Phe-GAA-2:18");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/^gap, 18, Phe-GAA-2/);
	});

	test("who is at a letter of a pair sees and hears the other one", async ({
		page,
	}) => {
		await opens(page, "folded");
		await field(page).fill("hairpins_3:6");
		await field(page).press("Enter");
		// ...(((((((....)))))))....
		await expect(here(page)).toHaveAccessibleName(
			"U, 6, pairs with 19, hairpins_3, 57 nt",
		);
		const pair = page.locator("[data-slot=letters-paired]");
		await expect(pair).toHaveCount(2);
		const [one, other] = await pair.evaluateAll((all) =>
			all.map((at) => at.getBoundingClientRect().x),
		);
		const [from, to] = [await spot(page, 2, 5), await spot(page, 2, 18)];
		expect(other - one).toBeCloseTo(to.x - from.x, 0);
		await page.keyboard.press("Home");
		await expect(pair).toHaveCount(0);
		await expect(here(page)).toHaveAccessibleName("G, 1");
		// And who points at it, also where a record is in lines.
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName("hairpins_3, 57 nt");
		await field(page).fill("19");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName("A, 19, pairs with 6");
		await expect(pair).toHaveCount(2);
	});
});

test.describe("what a review ran into", () => {
	const said = (page: Page) => page.locator("[data-slot=announcer]");
	const dev = (page: Page, what: "holds" | "fails", is: boolean) =>
		page.evaluate(
			([what, is]) => {
				if (window.sequenceDev) window.sequenceDev[what] = is;
			},
			[what, is] as const,
		);
	const asked = (page: Page) =>
		page.evaluate(() => window.sequenceDev?.asked.length ?? 0);
	const sought = (page: Page) =>
		page.evaluate(() => window.sequenceDev?.sought ?? []);
	const openedAt = async (page: Page, name: string) => {
		await field(page).fill(name);
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(new RegExp(`, ${name}\\b`));
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(new RegExp(`^${name}, `));
	};
	const pastes = (page: Page, text: string) =>
		field(page).evaluate((input, text) => {
			input.focus();
			const clipboardData = new DataTransfer();
			clipboardData.setData("text/plain", text);
			const event = new ClipboardEvent("paste", {
				clipboardData,
				bubbles: true,
				cancelable: true,
			});
			if (input.dispatchEvent(event))
				document.execCommand("insertText", false, text.replace(/\n/g, ""));
		}, text);

	test("a place is that of the record with this name, and not of the one that is open and has it in a longer one", async ({
		page,
	}) => {
		await opens(page, "library");
		await openedAt(page, "RNA-1000");
		await field(page).fill("RNA-100:30-52");
		await page.getByRole("button", { name: "Go to RNA-100, 30–52" }).click();
		await expect(pane(page)).toHaveAccessibleName(
			"RNA-100, 147 nt, probed with 2A3",
		);
		await expect(taken(page)).toContainText("30–52");
		// So is the name alone.
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await openedAt(page, "RNA-1000");
		await field(page).fill("RNA-100");
		await expect(
			page.getByRole("button", { name: "Go to RNA-100", exact: true }),
		).toBeVisible();
		// It ends before, and that is told of it.
		await field(page).fill("RNA-100:150");
		await expect(finder(page)).toContainText("Only 147 nt");
		await field(page).press("Enter");
		await expect(page.getByText("RNA-100 has 147 nt.")).toBeVisible();
		// Where no other one is called so, or has it in its name, it is this one.
		await field(page).fill("NA-1000:12");
		await page.getByRole("button", { name: "Go to RNA-1000, 12" }).click();
		await expect(here(page)).toHaveAccessibleName(/, 12$/);
		await expect(pane(page)).toHaveAccessibleName(/^RNA-1000, /);
	});

	test("in one record Enter before the names have come is not lost either", async ({
		page,
	}) => {
		await opens(page, "library");
		await openedAt(page, "RNA-012");
		await dev(page, "holds", true);
		await field(page).fill("RNA-700:5-9");
		await field(page).press("Enter");
		await dev(page, "holds", false);
		await expect(pane(page)).toHaveAccessibleName(/^RNA-700, /);
		await expect(taken(page)).toContainText("5–9");
	});

	test("a place is in the record that is framed, also where that was taken in a list of names", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-700");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, RNA-700\b/);
		await field(page).fill("35-52");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "1402");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("35–52");
		await expect(here(page)).toHaveAccessibleName(/, 52, RNA-700\b/);
	});

	test("of several that are taken in a list of names none is left alone among all", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-70");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "10");
		for (const name of ["RNA-701", "RNA-703", "RNA-705", "RNA-703"])
			await pane(page)
				.getByText(name)
				.click({ modifiers: ["ControlOrMeta"] });
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 sequences");
		await field(page).fill("");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "1402");
		await expect(copyTool(page)).toHaveAccessibleName(
			"Copy all 1,402 sequences",
		);
		// Where one of them is left it is that one, and not the one that was let go of.
		await field(page).fill("RNA-70");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 sequences");
		await pane(page)
			.getByText("RNA-701")
			.click({ modifiers: ["ControlOrMeta"] });
		await expect(copyTool(page)).toHaveAccessibleName("Copy 164 nt");
		await field(page).fill("35-52");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "1402");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 52, RNA-705\b/);
	});

	test("letters that no name is as long as are looked for, with the codes of several too", async ({
		page,
	}) => {
		await opens(page, "proteins");
		await pane(page).getByText("PNPase").first().click();
		await pastes(page, await copies(page));
		await expect(finder(page)).toContainText(/^1$/);
		expect((await field(page).inputValue()).length).toBeGreaterThan(200);
		await field(page).fill("no name is as long as this ".repeat(8));
		await expect(finder(page)).toContainText("Too long");
		// A record of an alignment has gaps, which are none of its letters.
		await opens(page, "aligned");
		await pane(page).getByText("Phe-GAA-2", { exact: true }).click();
		await pastes(page, await copies(page));
		await expect(finder(page)).toContainText("1");
	});

	test("gaps where records do not stand under each other have places, and are counted as the file has them", async ({
		page,
	}) => {
		await opens(page, "odd");
		await field(page).fill("and the second");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "1");
		await field(page).press("Enter");
		await expect(copyTool(page)).toHaveAccessibleName("Copy same, 17 nt");
		await copies(page);
		await expect(said(page)).toContainText("same, 17 nt copied");
		await field(page).fill("same:9");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 9, same\b/);
		await page.keyboard.press("Shift+ArrowDown");
		for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+ArrowRight");
		await expect(taken(page)).toContainText("9–17");
		expect(await copies(page)).toBe(
			">same/9-17\nNNAUGryGA\n>same/9-17\nugg-augcc\n",
		);
		await expect(said(page)).toContainText("2 sequences, 18 nt copied");
	});

	test("what is too much is never begun, also with the keys", async ({
		page,
	}) => {
		await opens(page, "genome");
		await pane(page).focus();
		await expect(here(page)).toHaveAccessibleName(/, chr1\b/);
		const before = await asked(page);
		await page.keyboard.press("ControlOrMeta+c");
		await expect(
			page.getByText(
				"All 248,956,422 bp: more than 5,000,000 letters cannot be copied at once.",
			),
		).toBeVisible();
		await page.keyboard.press("ControlOrMeta+a");
		await expect(copyTool(page)).toHaveAttribute("aria-disabled", "true");
		await pane(page).getByText("chr2").click();
		await expect(copyTool(page)).toHaveAccessibleName(
			"All 242,193,529 bp: more than 5,000,000 letters cannot be copied at once",
		);
		await expect(copyTool(page)).toHaveAttribute("aria-disabled", "true");
		// Of a list of names it is not known before, and the first of its letters say it.
		await field(page).fill("sapiens");
		await expect(pane(page)).toHaveAccessibleName(/with “sapiens”$/);
		await copyTool(page).click();
		await expect(
			page.getByText(
				"these are more than 5,000,000 letters, the most at once.",
			),
		).toBeVisible();
		expect(await asked(page)).toBeLessThan(before + 6);
	});

	test("who stands in a record that has not come yet copies that one", async ({
		page,
	}) => {
		await opens(page, "library");
		await pane(page).focus();
		await expect(here(page)).toHaveCount(1);
		await dev(page, "holds", true);
		for (let i = 0; i < 9; i++) await page.keyboard.press("PageDown");
		await expect(copyTool(page)).toHaveAccessibleName("Copy this sequence");
		await page.evaluate(() => navigator.clipboard.writeText("-"));
		await page.keyboard.press("ControlOrMeta+c");
		await dev(page, "holds", false);
		await expect.poll(() => clip(page)).not.toBe("-");
		expect((await clip(page)).match(/^>/gm)).toHaveLength(1);
	});

	test("the keys stay where somebody has them: in what comes next, and in the field", async ({
		page,
	}) => {
		await opens(page, "library");
		await dev(page, "holds", true);
		await field(page).fill("RNA-70");
		await field(page).press("ArrowDown");
		await expect(pane(page)).toBeFocused();
		await dev(page, "holds", false);
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "10");
		await expect(pane(page)).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(here(page)).toHaveAccessibleName(/, RNA-701\b/);
		// What is offered is gone once it is taken.
		await field(page).fill("UUUUCGACUCUACUCGAGUC");
		await page.getByRole("button", { name: /on the other strand/ }).focus();
		await page.keyboard.press("Enter");
		await expect(finder(page)).toContainText("1,402");
		await expect(field(page)).toBeFocused();
	});

	test("nobody is asked for what nobody wants to know any more", async ({
		page,
	}) => {
		await opens(page, "reads");
		await pane(page).focus();
		await page.keyboard.press("ControlOrMeta+a");
		await field(page).fill("22-23");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("22–23");
		const before = await asked(page);
		await expect.poll(() => asked(page)).toBeGreaterThan(before + 2);
		await dev(page, "holds", true);
		await page.keyboard.press("Escape");
		await expect(taken(page)).toHaveCount(0);
		const then = await asked(page);
		await dev(page, "holds", false);
		await page.waitForTimeout(600);
		// No more than the one that was under way.
		expect(await asked(page)).toBeLessThanOrEqual(then + 1);
		// Of a motif neither: one record is opened while they are counted.
		await opens(page, "genome");
		await field(page).fill("chrM:5");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, chrM\b/);
		await field(page).fill("GATTACAGATTACA");
		await expect
			.poll(async () => (await sought(page)).length)
			.toBeGreaterThan(1);
		await field(page).press("ArrowDown");
		await dev(page, "holds", true);
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(/^chrM, /);
		const ofAll = async () =>
			(await sought(page)).filter(({ nth }) => nth === undefined).length;
		const those = await ofAll();
		await dev(page, "holds", false);
		await expect(finder(page)).toContainText("None");
		expect(await ofAll()).toBeLessThanOrEqual(those + 1);
	});

	test("backwards through very many records it is no request for each of them", async ({
		page,
	}) => {
		await opens(page, "reads");
		await field(page).fill("read_1501:3");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 3, read_1501\b/);
		await field(page).fill("UUUUUUUU");
		await field(page).press("Shift+Enter");
		await expect(here(page)).toHaveAccessibleName(/, read_39994\b/);
		expect((await sought(page)).length).toBeLessThan(30);
	});

	test("a name among very many that have it in theirs is found", async ({
		page,
	}) => {
		await opens(page, "reads");
		await field(page).fill("read_1:5-9");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 9, read_1, /);
		await field(page).fill("ead_2:5");
		await field(page).press("Enter");
		await expect(
			page.getByText("11,111 sequences have “ead_2” in their names."),
		).toBeVisible();
	});

	test("where both strands have it at one place each of them is one", async ({
		page,
	}) => {
		await opens(page, "primers");
		await field(page).fill("GGNNC");
		await page.getByRole("button", { name: "Both strands" }).click();
		await expect(finder(page)).toContainText("13 in");
		for (let i = 1; i <= 8; i++) {
			await field(page).press("Enter");
			await expect(finder(page)).toContainText(`${i}/13`);
		}
		await expect(strand(page)).toHaveText("(−)");
		await expect(said(page)).toContainText(
			"8 of 13, p15_fwd, 10 to 14, other strand",
		);
		await field(page).press("Shift+Enter");
		await expect(finder(page)).toContainText("7/13");
		await expect(strand(page)).toHaveText("(+)");
	});

	test("and each of them is a step before all are known", async ({ page }) => {
		await opens(page, "genome");
		await field(page).fill("chr2:100,000,000");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, chr2\b/);
		await field(page).fill("GGNNC");
		/** Where it is, and on which strand, both at once. */
		const at = () =>
			page.getByRole("region", { name: "Sequences" }).evaluate((region) => {
				const place = region.querySelector("[data-slot=sequence-taken]");
				const way = region.querySelector("[aria-label='Reverse complement']");
				return [
					/[\d,]+–/.exec(place?.textContent ?? "")?.[0],
					way?.textContent,
				];
			});
		let last: Awaited<ReturnType<typeof at>> = [];
		const steps = async (key: string) => {
			await field(page).press(key);
			const before = last.join();
			await expect.poll(async () => (await at()).join()).not.toBe(before);
			const own = last;
			last = await at();
			return own;
		};
		for (let i = 0; i < 60; i++) {
			const before = await steps("Enter");
			if (before[0] && before[0] === last[0]) break;
		}
		const [place, way] = last;
		expect(way).toBe("(−)");
		await steps("Shift+Enter");
		expect(last).toEqual([place, "(+)"]);
	});

	test("what was found on the other strand is still that in the record by itself", async ({
		page,
	}) => {
		await opens(page, "primers");
		await field(page).fill("TTAG");
		await page.getByRole("button", { name: "Both strands" }).click();
		const isTurned = () => strand(page).getAttribute("aria-pressed");
		for (let i = 0; i < 12; i++) {
			await field(page).press("Enter");
			await expect(finder(page)).toContainText(`${i + 1}/`);
			if ((await isTurned()) === "true") break;
		}
		expect(await copies(page)).toBe("TTAG");
		await field(page).press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(/^p\d\d_/);
		await expect(strand(page)).toHaveText("(−)");
		expect(await copies(page)).toBe("TTAG");
		await expect(
			page.getByRole("button", { name: "Both strands" }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(finder(page)).toContainText("1/");
	});

	test("an alignment that is wider than what is read at a time says how many letters there are", async ({
		page,
	}) => {
		await opens(page, "wide");
		await pane(page).focus();
		await expect(copyTool(page)).toHaveAccessibleName("Copy wide_1, 830 nt");
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName("wide_1, 830 nt");
		await expect(field(page)).toHaveAccessibleName("Find in 830 nt");
		await field(page).fill("9000");
		await expect(finder(page)).toContainText("Only 8,000 columns");
		await field(page).press("Escape");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		// What stands before a block is none of what is copied.
		await pane(page).getByText("wide_1", { exact: true }).click();
		await page.keyboard.press("ControlOrMeta+a");
		await field(page).fill("7800-7801");
		await field(page).press("Enter");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 700 × 2");
		expect((await copies(page)).match(/^>/gm)).toHaveLength(700);
	});

	test("what goes on over many gaps is marked to its end", async ({ page }) => {
		await opens(page, "wide&theme=light");
		await pane(page).focus();
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(/^wide_1, /);
		await page.keyboard.press("Escape");
		await field(page).fill("GGAUUACA");
		await expect(finder(page)).toContainText("1");
		/** Whether a letter in the lines stands on what was found. */
		const isMarked = (column: number) =>
			page.locator("[data-slot=letters-drawn]").evaluate((one, column) => {
				const canvas = one as HTMLCanvasElement;
				const by = canvas.width / canvas.getBoundingClientRect().width;
				const [line, at] = [Math.floor(column / 90), column % 90];
				const x = at * 10 + Math.floor(at / 10) * 8 + 5;
				const [r, g, b] =
					canvas
						.getContext("2d")
						?.getImageData(x * by, (line * 26 + 1) * by, 1, 1).data ?? [];
				const found = getComputedStyle(canvas).getPropertyValue("--found");
				const own = [r, g, b].map((n) => n.toString(16).padStart(2, "0"));
				return `#${own.join("")}` === found.trim();
			}, column);
		// It is from 63 to 110, and the line has 90.
		await expect.poll(() => isMarked(64)).toBe(true);
		expect(await isMarked(107)).toBe(true);
		expect(await isMarked(112)).toBe(false);
	});

	test("what is counted is marked, and what is not is not: codes and gaps of the file", async ({
		page,
	}) => {
		await opens(page, "odd");
		await field(page).fill("AUGRYGAU");
		await expect(finder(page)).toContainText("1");
		await field(page).fill("CCAUGGAUG");
		await expect(finder(page)).toContainText("None");
	});

	test("a search that fails is over, and a file that has changed is told once", async ({
		page,
	}) => {
		await opens(page, "library");
		await dev(page, "fails", true);
		await field(page).fill("GGAUUACA");
		await expect(
			page.getByText("The file is missing or cannot be read.").first(),
		).toBeVisible();
		await page.waitForTimeout(600);
		await expect(page.locator("[data-slot=sequence-looks]")).toHaveCount(0);
		await opens(page, "library");
		await page.evaluate(() => {
			if (window.sequenceDev) window.sequenceDev.version = 2;
		});
		await field(page).fill("GGAUUACA");
		await expect(
			page.getByText("The file has changed: these are its sequences now."),
		).toBeVisible();
		await expect(finder(page)).toContainText("158");
		await expect(page.getByText("The file has changed meanwhile.")).toHaveCount(
			0,
		);
	});

	test("after a press on the bar too it is seen that letters are missing", async ({
		page,
	}) => {
		await opens(page, "library");
		await dev(page, "holds", true);
		const bar = await page.locator("[data-slot=bar-along]").boundingBox();
		if (!bar) throw new Error("no bar");
		await page.mouse.click(bar.x + 6, bar.y + bar.height - 30);
		// Until now: a pointer that moves would draw it anew.
		for (let i = 0; i < 4; i++)
			await page.mouse.click(bar.x + 6, bar.y + bar.height - 30);
		await expect(page.locator("[data-slot=letters-gap]")).toHaveCount(1);
		await dev(page, "holds", false);
		await expect(page.locator("[data-slot=letters-gap]")).toHaveCount(0);
	});
});

test.describe("what no test had noticed", () => {
	const dev = (page: Page, holds: boolean) =>
		page.evaluate((holds) => {
			if (window.sequenceDev) window.sequenceDev.holds = holds;
		}, holds);
	const lettersOf = (record: string) =>
		record.replace(/^>.*$/gm, "").replace(/\s/g, "");

	test("a part of an aligned record is called by its places in that record", async ({
		page,
	}) => {
		await opens(page, "aligned");
		await pane(page).getByText("Phe-GAA-2", { exact: true }).click();
		const own = lettersOf(await copies(page)).replaceAll("-", "");
		// Its gap is at column 18.
		await field(page).fill("Phe-GAA-2:25-35");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("25–35");
		await page.keyboard.press("Shift+ArrowDown");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 × 11");
		const [name, letters] = (await copies(page)).split("\n");
		expect(name).toBe(">Phe-GAA-2/24-34");
		expect(letters).toBe(own.slice(23, 34));
	});

	test("one record of an alignment is copied without its gaps, and several with them", async ({
		page,
	}) => {
		await opens(page, "aligned");
		await pane(page).getByText("Phe-GAA-2", { exact: true }).click();
		await expect(copyTool(page)).toHaveAccessibleName("Copy 72 nt");
		const whole = lettersOf(await copies(page));
		expect(whole).toMatch(/^[ACGU]{72}$/);
		// A part of it, over its gap at column 18.
		await field(page).fill("Phe-GAA-2:10-25");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("10–25");
		const part = await copies(page);
		expect(part).toBe(whole.slice(9, 24));
		// Two of them stand under each other still.
		await page.keyboard.press("Shift+ArrowDown");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 × 16");
		const lines = (await copies(page)).trim().split("\n");
		expect(lines[1]).toHaveLength(16);
		expect(lines[1]).toContain("-");
		expect(lines[1].replace("-", "")).toBe(part);
	});

	test("the other strand has no brackets, and several records are never turned", async ({
		page,
	}) => {
		await opens(page, "folded");
		await draws(page, [0, 3], [0, 12]);
		await expect(taken(page)).toContainText("4–13");
		const [letters] = (await copies(page)).split("\n");
		await strand(page).click();
		const turned = await copies(page);
		expect(turned).toMatch(/^[ACGU]{10}$/);
		expect(turned).not.toBe(letters);
		// With another record it is not turned any more: nothing says so, and the names have the places as they are.
		await pane(page).focus();
		await page.keyboard.press("Shift+ArrowDown");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 × 10");
		await expect(strand(page)).toHaveCount(0);
		const both = (await copies(page)).split("\n");
		expect(both.slice(0, 2)).toEqual([">hairpins_1/4-13", letters]);
		expect(both[2]).toMatch(/^[().]{10}$/);
	});

	test("a drag that is held beyond an edge goes on, and takes what comes", async ({
		page,
	}) => {
		await opens(page, "library");
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		const from = await spot(page, 1, 4);
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width - 2, box.y + box.height + 20, {
			steps: 4,
		});
		/** To which place, and in how many records. */
		const reached = async () => {
			const to = /–(\d+)/.exec((await taken(page).textContent()) ?? "");
			const n = /(\d+)(?: ×|$)/.exec(
				(await copyTool(page).getAttribute("aria-label")) ?? "",
			);
			return [Number(to?.[1]) > 130, Number(n?.[1]) > 30];
		};
		await expect.poll(reached).toEqual([true, true]);
		await page.mouse.up();
		// Escape while it is drawn leaves what was taken before.
		const before = await taken(page).textContent();
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move(from.x + 60, from.y, { steps: 3 });
		await expect(taken(page)).not.toHaveText(before ?? "");
		await page.keyboard.press("Escape");
		await expect(taken(page)).toHaveText(before ?? "");
		await page.mouse.up();
	});

	test("the size of what was taken before is not told of something else", async ({
		page,
	}) => {
		await opens(page, "genome");
		await field(page).fill("chr2:100,000,001-100,050,000");
		await field(page).press("Enter");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 50,000 bp");
		await dev(page, true);
		await page.keyboard.press("Shift+ArrowRight");
		await expect(taken(page)).toContainText("–100,050,001");
		await expect(copyTool(page)).toHaveAccessibleName("Copy");
		await dev(page, false);
		await expect(copyTool(page)).toHaveAccessibleName("Copy 50,001 bp");
	});

	test("finds of other letters that come late are none of these", async ({
		page,
	}) => {
		await opens(page, "genome");
		// They come in many parts, and these are on their way as others are looked for.
		await field(page).fill("GATTACA");
		await expect(finder(page)).toContainText(/\d\+/);
		await field(page).fill("NNNNNNNN");
		await expect(finder(page)).toContainText(/^\d\+±$/);
		const asked = () =>
			page.evaluate(
				() =>
					window.sequenceDev?.sought.filter(({ what }) => what === "GATTACA")
						.length,
			);
		const then = await asked();
		await page.waitForTimeout(600);
		await expect(finder(page)).toContainText(/^\d\+?(?: in 2)?±$/);
		expect(await asked()).toBe(then);
	});

	test("steps go round the end before all are known", async ({ page }) => {
		await opens(page, "genome&file=slow");
		await field(page).fill("chrM:16,000");
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, chrM\b/);
		// The first of them is at the beginning of the file.
		await field(page).fill("NNNNNNNN");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("1–10,000", { timeout: 20_000 });
		await expect(here(page)).toHaveAccessibleName(/, chr1\b/);
	});

	test("of letters without another strand none is looked through", async ({
		page,
	}) => {
		await opens(page, "proteins");
		await field(page).fill("KRKRKRKRKR");
		await expect(finder(page)).toContainText("None");
		await page.waitForTimeout(300);
		const sought = await page.evaluate(() => window.sequenceDev?.sought);
		expect(sought?.map(({ both }) => both)).toEqual([false]);
	});

	test("a part that is too much is refused before anything is read", async ({
		page,
	}) => {
		await opens(page, "genome");
		await field(page).fill("chr2:1,000,001-7,000,000");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("1,000,001–7,000,000");
		const asked = () => page.evaluate(() => window.sequenceDev?.asked.length);
		const before = await asked();
		await copyTool(page).click();
		await expect(
			page.getByText(
				"these are more than 5,000,000 letters, the most at once.",
			),
		).toBeVisible();
		expect(await asked()).toBe(before);
	});

	test("a block is counted by its letters as soon as one record ends before it", async ({
		page,
	}) => {
		// The first one has 22 letters, and the second one 18: no other is shorter.
		await opens(page, "primers");
		await draws(page, [0, 9], [1, 18]);
		await expect(taken(page)).toContainText("10–19");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 19 nt in 2");
		await page.keyboard.press("Shift+ArrowLeft");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 2 × 9");
	});

	test("records that are taken one by one are seen so, and a press under them lets go", async ({
		page,
	}) => {
		await opens(page, "odd");
		const colourOf = (name: string) =>
			pane(page)
				.getByText(name, { exact: true })
				.first()
				.evaluate((at) => getComputedStyle(at).color);
		await pane(page).getByText("same", { exact: true }).first().click();
		// What is not known has no share of G and C.
		await expect(taken(page)).toContainText("57 % GC");
		await pane(page)
			.getByText("strange", { exact: true })
			.click({ modifiers: ["ControlOrMeta"] });
		await page.mouse.move(0, 0);
		await expect
			.poll(async () => (await colourOf("empty")) === (await colourOf("same")))
			.toBe(false);
		expect(await colourOf("strange")).toBe(await colourOf("same"));
		const box = await pane(page).boundingBox();
		if (!box) throw new Error("no pane");
		await page.mouse.click(box.x + 300, box.y + 24 + 9 * 22);
		await expect(here(page)).toHaveCount(0);
		await expect(copyTool(page)).toHaveAccessibleName("Copy all 7 sequences");
	});

	test("whoever goes on from where letters did not come reads the next ones", async ({
		page,
	}) => {
		await opens(page, "library");
		await page.evaluate(() => {
			if (window.sequenceDev) window.sequenceDev.fails = true;
		});
		await pane(page).hover();
		await page.mouse.wheel(0, 9_000);
		const why = page.getByText("The file is missing or cannot be read.");
		await expect(why).toBeVisible();
		await page.evaluate(() => {
			if (window.sequenceDev) window.sequenceDev.fails = false;
		});
		await page.mouse.wheel(0, 9_000);
		await expect(pane(page)).toContainText(/RNA-8\d\d/);
		await expect(why).toHaveCount(0);
	});

	test("what somebody asked for other words is not done for these", async ({
		page,
	}) => {
		await opens(page, "library");
		await dev(page, true);
		await field(page).fill("RNA-70");
		await field(page).press("Enter");
		await field(page).fill("RNA-01");
		await dev(page, false);
		await expect(pane(page)).toHaveAccessibleName(/with “RNA-01”$/);
		await page.waitForTimeout(300);
		await expect(field(page)).toBeFocused();
		// Nor is it led to what was looked for before.
		await opens(page, "genome");
		await dev(page, true);
		await field(page).fill("GATTACA");
		await field(page).press("Enter");
		const sought = () =>
			page.evaluate(() => window.sequenceDev?.sought.length ?? 0);
		await expect.poll(sought).toBeGreaterThan(0);
		await field(page).fill("");
		await dev(page, false);
		await page.waitForTimeout(600);
		await expect(here(page)).toHaveCount(0);
	});
});

test.describe("what the second review ran into", () => {
	const holds = (page: Page, holds: boolean) =>
		page.evaluate((holds) => {
			if (window.sequenceDev) window.sequenceDev.holds = holds;
		}, holds);

	test("brackets of an alignment, which are a record too, are copied so that the next program reads them, or left out", async ({
		page,
	}) => {
		await opens(page, "shared");
		await pane(page).focus();
		await page.keyboard.press("ControlOrMeta+a");
		expect((await copies(page)).split("\n").slice(-3)).toEqual([
			">SS_cons",
			"<<<<<<<<....>>>>>>>>",
			"",
		]);
		// From here on they begin with what only a name does.
		await draws(page, [0, 12], [2, 15]);
		const text = await copies(page);
		expect(text.match(/>/g)).toHaveLength(2);
		expect(text).toMatch(/^>one\/1-16\/12-14\n[^>]+>two\/5-20\/12-14\n[^>]+$/);
		await expect(
			page.getByText(
				"Copied without “SS_cons”, which would begin with “>” as only a name does.",
			),
		).toBeVisible();
		// Of it alone the brackets are what is wanted.
		await draws(page, [2, 12], [2, 15]);
		expect(await copies(page)).toBe(">>>>");
	});

	test("two numbers lead into the record that is called like the first", async ({
		page,
	}) => {
		await opens(page, "named");
		await field(page).fill("17:2000");
		await expect(
			finder(page).getByRole("button", { name: "Go to 17, 2,000" }),
		).toBeVisible();
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/, 2,000, 17\b/);
		// From within another one too.
		await pane(page).getByText("chr1", { exact: true }).dblclick();
		await expect(pane(page)).toHaveAccessibleName(/^chr1, /);
		await field(page).fill("17:2000");
		await field(page).press("Enter");
		await expect(pane(page)).toHaveAccessibleName(/^17, /);
		await expect(taken(page)).toHaveText("2,000");
		// Where none is called so they are a stretch.
		await field(page).fill("18:20");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("18–20");
	});

	test("a name that is written exactly so comes before one in other letters", async ({
		page,
	}) => {
		await opens(page, "named");
		for (const name of ["U6", "u6"]) {
			await field(page).fill(`${name}:3-5`);
			await field(page).press("Enter");
			await expect(taken(page)).toContainText("3–5");
			await expect(here(page)).toHaveAccessibleName(
				new RegExp(`, 5, ${name}, `),
			);
			await page.keyboard.press("Escape");
		}
	});

	test("in one record a name that looks like a place leads to the one that has it", async ({
		page,
	}) => {
		await opens(page, "named");
		for (const name of ["chr1:27915-28215", "HLA-A*01:09"]) {
			await pane(page).getByText("17", { exact: true }).dblclick();
			await expect(pane(page)).toHaveAccessibleName(/^17, /);
			await field(page).fill(name);
			await expect(
				finder(page).getByRole("button", { name: `Go to ${name}` }),
			).toBeVisible();
			await field(page).press("Enter");
			await expect
				.poll(() => pane(page).getAttribute("aria-label"))
				.toContain(`${name}, `);
			await page.keyboard.press("ControlOrMeta+[");
			await expect(pane(page)).toHaveAccessibleName(/7 sequences$/);
		}
	});

	test("what is copied of an alignment leads back to the same letters in one record too", async ({
		page,
	}) => {
		await opens(page, "aligned");
		// The gap of this one is before them.
		await pane(page).getByText("Phe-GAA-2", { exact: true }).dblclick();
		await expect(pane(page)).toHaveAccessibleName(/^Phe-GAA-2, /);
		await field(page).fill("Phe-GAA-2/24-34");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("25–35");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 11 nt");
		// And into another one.
		await field(page).fill("Gly-GCC-3/24-34");
		await field(page).press("Enter");
		await expect(pane(page)).toHaveAccessibleName(/^Gly-GCC-3, /);
		await expect(copyTool(page)).toHaveAccessibleName("Copy 11 nt");
		await field(page).fill("Gly-GCC-3/90");
		await field(page).press("Enter");
		await expect(page.getByText(/^Gly-GCC-3 has /)).toBeVisible();
	});

	test("an answer that comes late takes nothing away that was written since", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-900:3-5");
		await expect(
			finder(page).getByRole("button", { name: /^Go to/ }),
		).toBeVisible();
		await holds(page, true);
		await field(page).press("Enter");
		await field(page).fill("GGAUUACA");
		await holds(page, false);
		await expect(finder(page)).toContainText(/^158/);
		await expect(field(page)).toHaveValue("GGAUUACA");
		await expect(field(page)).toBeFocused();
	});

	test("nothing is told of a name that is not there once something else is written", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-9999: 3");
		// What it can be is known, and only the place is still looked for.
		await page.waitForTimeout(500);
		// It could be told for a moment only.
		await page.evaluate(() =>
			new MutationObserver(() => {
				if (document.body.textContent?.includes("No sequence is named"))
					document.title = "told";
			}).observe(document.body, {
				subtree: true,
				childList: true,
				characterData: true,
			}),
		);
		await holds(page, true);
		await field(page).press("Enter");
		await field(page).fill("GGAUUACA");
		await holds(page, false);
		await expect(finder(page)).toContainText(/^158/);
		await page.waitForTimeout(300);
		await expect(page).not.toHaveTitle("told");
		// It is told to who still asks for it.
		await field(page).fill("RNA-9999: 3");
		await field(page).press("Enter");
		await expect(
			page.getByText("No sequence is named “RNA-9999”.").first(),
		).toBeVisible();
		await expect(page).toHaveTitle("told");
	});

	test("nobody is led to a place in a record that comes once something else is written", async ({
		page,
	}) => {
		await opens(page, "library");
		await pane(page).focus();
		await expect(here(page)).toHaveCount(1);
		await holds(page, true);
		for (let i = 0; i < 9; i++) await page.keyboard.press("PageDown");
		await field(page).fill("150");
		await field(page).press("Enter");
		await field(page).fill("GGAUUACA");
		await holds(page, false);
		await expect(finder(page)).toContainText(/^158/);
		await expect(field(page)).toHaveValue("GGAUUACA");
		await expect(field(page)).toBeFocused();
	});

	test("one that is open stays open where others have come before it", async ({
		page,
	}) => {
		await opens(page, "library");
		await pane(page).getByText("RNA-003", { exact: true }).dblclick();
		await expect(pane(page)).toHaveAccessibleName(/^RNA-003, /);
		await page.evaluate(() => {
			const dev = window.sequenceDev;
			if (!dev) return;
			dev.before = 1;
			dev.version = 2;
		});
		// Whoever looks for something asks the file.
		await field(page).fill("GGAUUACA");
		await expect(
			page.getByText("The file has changed: these are its sequences now."),
		).toBeVisible();
		await expect(pane(page)).toHaveAccessibleName(/^RNA-003, /);
		await field(page).fill("");
		await pane(page).focus();
		await page.keyboard.press("ControlOrMeta+[");
		await expect(pane(page)).toHaveAccessibleName(/1,403 sequences$/);
	});

	test("two with the same name can be told apart where they are offered", async ({
		page,
	}) => {
		await opens(page, "odd");
		await pane(page).getByText("strange", { exact: true }).dblclick();
		await expect(pane(page)).toHaveAccessibleName(/^strange, /);
		await field(page).fill("same");
		const offer = (nth: number) =>
			finder(page).getByRole("button", {
				name: `Go to same (sequence ${nth})`,
			});
		await expect(offer(2)).toBeVisible();
		await offer(3).click();
		await expect(pane(page)).toHaveAccessibleName(
			/^same, 17 nt, and the second$/,
		);
	});

	test("before the first of very many there is none, and that is said", async ({
		page,
	}) => {
		await opens(page, "genome");
		await pane(page).focus();
		await field(page).fill("GATTACA");
		await field(page).press("Enter");
		await expect(taken(page)).toBeVisible();
		await field(page).press("Shift+Enter");
		await expect(page.getByText("This is the first one.")).toBeVisible();
	});

	test("the marks beside the bar are where the records are", async ({
		page,
	}) => {
		await opens(page, "reads");
		await field(page).fill("UUUUUUUU");
		// The 7th and the 39,001st of 40,000 have it.
		const marks = page.locator("[data-slot=bar-mark]");
		await expect(marks).toHaveCount(2);
		const at = await marks.evaluateAll((all) =>
			all.map((one) => {
				const { top } = one.getBoundingClientRect();
				const room = one.parentElement?.getBoundingClientRect();
				return room ? (top - room.top) / room.height : 0;
			}),
		);
		expect(at[0]).toBeLessThan(0.02);
		expect(at[1]).toBeGreaterThan(0.95);
		expect(at[1]).toBeLessThan(0.99);
		// A press on one leads there.
		const last = await marks.nth(1).boundingBox();
		if (!last) throw new Error("no mark");
		await page.mouse.click(last.x + 4, last.y + 1);
		await expect(here(page)).toHaveAccessibleName(/, read_1000, /);
	});

	test("one that has nothing to open says so", async ({ page }) => {
		await opens(page, "named");
		await pane(page).getByText("none", { exact: true }).click();
		await page.keyboard.press("Enter");
		await expect(page.getByText("none has no letters.")).toBeVisible();
	});

	test("who listens hears what is written behind a name, and the share of G and C", async ({
		page,
	}) => {
		await opens(page, "library");
		await pane(page).getByText("RNA-001", { exact: true }).click();
		await expect(here(page)).toHaveAccessibleName(/145 nt, \d+ % GC$/);
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(
			"RNA-001, 145 nt, probed with 2A3",
		);
	});

	test("the letters of one record are read without those of the others", async ({
		page,
	}) => {
		await opens(page, "genome");
		await pane(page).getByText("chr1", { exact: true }).dblclick();
		await expect(pane(page)).toHaveAccessibleName(/^chr1, /);
		await field(page).fill("100,000,000");
		const before = await page.evaluate(
			() => window.sequenceDev?.asked.length ?? 0,
		);
		await field(page).press("Enter");
		await expect(here(page)).toHaveAccessibleName(/^\w, 100,000,000/);
		const limits = await page.evaluate(
			(before) =>
				window.sequenceDev?.asked.slice(before).map(({ limit }) => limit),
			before,
		);
		expect(limits?.length).toBeGreaterThan(0);
		expect(new Set(limits)).toEqual(new Set([1]));
	});

	test("names that become longer further down are whole there too", async ({
		page,
	}) => {
		await opens(page, "numbered");
		await pane(page).focus();
		await page.keyboard.press("ControlOrMeta+End");
		const name = pane(page).getByText("seq_1402", { exact: true });
		await expect(name).toBeVisible();
		await expect
			.poll(() => name.evaluate((at) => at.scrollWidth - at.clientWidth))
			.toBe(0);
	});

	test("who comes back to a list of names is where they were in it", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("RNA-70");
		await expect(pane(page)).toHaveAttribute("aria-rowcount", "10");
		await field(page).press("Enter");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(pane(page)).toHaveAccessibleName(/^RNA-702, /);
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ControlOrMeta+[");
		await expect(pane(page)).toHaveAccessibleName(/10 sequences with/);
		await expect(here(page)).toHaveAccessibleName(/, 3, RNA-702\b/);
		await page.keyboard.press("ArrowDown");
		await expect(here(page)).toHaveAccessibleName(/, 3, RNA-703\b/);
	});

	test("whole records are taken with the keys, as in a table", async ({
		page,
	}) => {
		await opens(page, "library");
		await pane(page).focus();
		await page.keyboard.press("Shift+Space");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 145 nt");
		await page.keyboard.press("Shift+ArrowDown");
		await page.keyboard.press("Shift+ArrowDown");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 3 sequences");
		expect(await copies(page)).toMatch(
			/^>RNA-001 probed with 2A3\n[^>]+>RNA-002\n[^>]+>RNA-003\n[^>]+$/,
		);
	});

	test("what is copied of an alignment leads back to the same letters", async ({
		page,
	}) => {
		await opens(page, "aligned");
		await field(page).fill("Phe-GAA-2:25-35");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("25–35");
		await page.keyboard.press("Shift+ArrowDown");
		const [head, letters] = (await copies(page)).split("\n");
		expect(head).toBe(">Phe-GAA-2/24-34");
		await field(page).fill(head.slice(1));
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("25–35");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 11 nt");
		expect(await copies(page)).toBe(letters);
	});
});

test.describe("what the third review ran into", () => {
	const dev = (page: Page, what: Partial<NonNullable<Window["sequenceDev"]>>) =>
		page.evaluate((what) => {
			if (window.sequenceDev) Object.assign(window.sequenceDev, what);
		}, what);
	const opensNamed = async (page: Page, name: string) => {
		await pane(page).getByText(name, { exact: true }).dblclick();
		await expect(pane(page)).toHaveAccessibleName(new RegExp(`^${name}, `));
	};

	test("who opens another one while the last one is looked for stays there", async ({
		page,
	}) => {
		await opens(page, "library&file=slow");
		await opensNamed(page, "RNA-012");
		await dev(page, { version: 2, before: 1 });
		await field(page).fill("GGAUUACA");
		await expect(pane(page)).toHaveAccessibleName(/1,403 sequences$/, {
			timeout: 15_000,
		});
		await opensNamed(page, "RNA-004");
		await page.waitForTimeout(3000);
		await expect(pane(page)).toHaveAccessibleName(/^RNA-004, /);
	});

	test("two numbers are a stretch, also where a name has the first one in it", async ({
		page,
	}) => {
		await opens(page, "library");
		await field(page).fill("30:40");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("30–40");
		await expect(here(page)).toHaveAccessibleName(/, 40, RNA-001\b/);
	});

	test("letters of another aligned record are those, and only as long as somebody wants them", async ({
		page,
	}) => {
		await opens(page, "aligned");
		await pane(page).getByText("Phe-GAA-2", { exact: true }).click();
		const [, ...lines] = (await copies(page)).trim().split("\n");
		const whole = lines.join("");
		await opensNamed(page, "Gly-GCC-3");
		await field(page).fill("Phe-GAA-2/24-34");
		const offer = page.getByRole("button", { name: "Go to Phe-GAA-2/24–34" });
		await expect(offer).toBeVisible();
		await dev(page, { holds: true });
		await field(page).press("Enter");
		await field(page).fill("GGAU");
		await dev(page, { holds: false });
		await page.waitForTimeout(500);
		await expect(field(page)).toHaveValue("GGAU");
		await expect(pane(page)).toHaveAccessibleName(/^Gly-GCC-3, /);
		await field(page).fill("Phe-GAA-2/24-34");
		await offer.click();
		await expect(pane(page)).toHaveAccessibleName(/^Phe-GAA-2, /);
		expect(await copies(page)).toBe(whole.slice(23, 34));
	});
});

test.describe("what another reader of the repairs ran into", () => {
	const dev = (page: Page, what: Partial<NonNullable<Window["sequenceDev"]>>) =>
		page.evaluate((what) => {
			if (window.sequenceDev) Object.assign(window.sequenceDev, what);
		}, what);

	test("letters of an aligned record are counted to where they are, however far that is", async ({
		page,
	}) => {
		await opens(page, "genomes");
		// Nine of ten columns have a letter: these go over the end of the first million.
		await field(page).fill("genome_1/899901-900100");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("999,889–1,000,111");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 200 bp");
		expect((await copies(page)).replace(/\s/g, "")).toHaveLength(200);
		await field(page).fill("genome_1/1000000-1000010");
		await field(page).press("Enter");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 11 bp");
		// And no further than that.
		const parts = () =>
			page.evaluate(
				() =>
					window.sequenceDev?.asked.filter(({ across }) => across > 100_000)
						.length,
			);
		const before = await parts();
		await field(page).fill("genome_1/5-9");
		await field(page).press("Enter");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 5 bp");
		expect(await parts()).toBe((before ?? 0) + 1);
		await field(page).fill("genome_1/1079991-1080100");
		await field(page).press("Enter");
		await expect(
			page.getByText("genome_1 has 1,080,000 bp.").first(),
		).toBeVisible();
		await expect(copyTool(page)).toHaveAccessibleName("Copy 10 bp");
	});

	test("the dots of a structure that is a record are none of its gaps", async ({
		page,
	}) => {
		await opens(page, "shared");
		await field(page).fill("SS_cons:5-14");
		await field(page).press("Enter");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 10 columns");
		expect(await copies(page)).toBe("<<<<....>>");
		// It folds, and has no other strand.
		await expect(strand(page)).toHaveCount(0);
		await pane(page).getByText("SS_cons", { exact: true }).click();
		await expect(copyTool(page)).toHaveAccessibleName("Copy 20 columns");
		expect(await copies(page)).toBe(">SS_cons\n<<<<<<<<....>>>>>>>>\n");
		await expect(page.getByText("SS_cons, 20 columns copied")).toHaveCount(1);
		// Among others its signs are no letters.
		await page.keyboard.press("ControlOrMeta+a");
		await copies(page);
		await expect(page.getByText("3 sequences, 36 nt copied")).toHaveCount(1);
		// A letter's record next to it goes without its gaps, as before.
		await field(page).fill("one/1-16:1-5");
		await field(page).press("Enter");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 4 nt");
		expect(await copies(page)).toBe("GGGA");
	});

	test("dots far from everything that folds are those of a structure too", async ({
		page,
	}) => {
		await opens(page, "genomes");
		await field(page).fill("SS_cons:20-35");
		await field(page).press("Enter");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 16 columns");
		expect(await copies(page)).toBe("................");
		await field(page).fill("SS_cons:5995-6010");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("5,995–6,010");
		await expect(copyTool(page)).toHaveAccessibleName("Copy 16 columns");
		expect(await copies(page)).toBe("......<<<<<....>");
		await field(page).fill("SS_cons:700001-700008");
		await field(page).press("Enter");
		await expect(taken(page)).toContainText("700,001–700,008");
		expect(await copies(page)).toBe("........");
	});

	for (const [what, from] of [
		["a place", "RNA-700:5-9"],
		["a find", "GGAUUACA"],
	])
		test(`${what} that comes late takes nothing away that was taken since`, async ({
			page,
		}) => {
			await opens(page, "library");
			// The one is known as a name already; the other is still looked for.
			if (what === "a find") await dev(page, { holds: true });
			await field(page).fill(from);
			if (what === "a place")
				await expect(
					finder(page).getByRole("button", { name: /^Go to/ }),
				).toBeVisible();
			await dev(page, { holds: true });
			await field(page).press("Enter");
			await page.waitForTimeout(100);
			await pane(page).getByText("RNA-003", { exact: true }).click();
			await expect(copyTool(page)).toHaveAccessibleName("Copy 171 nt");
			await dev(page, { holds: false });
			await page.waitForTimeout(600);
			await expect(copyTool(page)).toHaveAccessibleName("Copy 171 nt");
			expect(await copies(page)).toMatch(/^>RNA-003\b/);
		});

	for (const words of ["RNA-700:5-9", "GGAUUACA"])
		test(`who goes into the letters before the answer is still led to ${words}`, async ({
			page,
		}) => {
			await opens(page, "library");
			await dev(page, { holds: true });
			await field(page).fill(words);
			await field(page).press("Enter");
			await page.keyboard.press("ArrowDown");
			await expect(pane(page)).toBeFocused();
			// They stand at the first letter, which nobody has chosen.
			await expect(here(page)).toHaveAccessibleName(/, 1, RNA-001\b/);
			await dev(page, { holds: false });
			await expect(copyTool(page)).toHaveAccessibleName(
				words === "GGAUUACA" ? "Copy 8 nt" : "Copy 5 nt",
			);
			await expect(pane(page)).toBeFocused();
		});

	test("letters of an aligned record that come late change nothing, among all and in one", async ({
		page,
	}) => {
		await opens(page, "aligned");
		// Its name and length are here, and its letters are asked for.
		await dev(page, { holds: true });
		await field(page).fill("Phe-GAA-2/24-34");
		await field(page).press("Enter");
		await page.waitForTimeout(100);
		await field(page).fill("GGAU");
		await dev(page, { holds: false });
		await page.waitForTimeout(600);
		await expect(field(page)).toHaveValue("GGAU");
		await expect(here(page)).toHaveCount(0);
		await field(page).fill("");
		await pane(page).getByText("Gly-GCC-3", { exact: true }).dblclick();
		await expect(pane(page)).toHaveAccessibleName(/^Gly-GCC-3, /);
		await field(page).fill("Gly-GCC-3/5-9");
		await expect(
			finder(page).getByRole("button", { name: /^Go to/ }),
		).toBeVisible();
		for (const does of ["writes", "takes"]) {
			await field(page).fill("Gly-GCC-3/5-9");
			await page.waitForTimeout(300);
			await dev(page, { holds: true });
			await field(page).press("Enter");
			await page.waitForTimeout(100);
			if (does === "writes") await field(page).fill("GGAU");
			else {
				await pane(page).focus();
				await page.keyboard.press("ControlOrMeta+a");
			}
			const name = await copyTool(page).getAttribute("aria-label");
			await dev(page, { holds: false });
			await page.waitForTimeout(600);
			await expect(copyTool(page)).toHaveAccessibleName(name ?? "");
			await expect(field(page)).toHaveValue(
				does === "writes" ? "GGAU" : "Gly-GCC-3/5-9",
			);
		}
	});
});
