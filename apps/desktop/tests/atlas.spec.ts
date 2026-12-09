import { expect, type Page, test } from "@playwright/test";
import { type FixtureOptions, installFixture } from "../src/fixture/runtime";

async function inspect(
	page: Page,
	sequence: string,
	structure = "",
	options: FixtureOptions = {},
) {
	await page.addInitScript(installFixture, options);
	await page.goto("/#atlas");
	await expect(
		page.getByRole("combobox", { name: "Feature", exact: true }),
	).not.toHaveValue("");
	await page.getByLabel("Atlas RNA sequence").fill(sequence);
	if (structure) await page.getByLabel("Known structure").fill(structure);
	await page.getByRole("button", { name: "Inspect feature" }).click();
	await expect(
		page.getByRole("heading", { name: "Concept evidence" }),
	).toBeVisible({ timeout: 20_000 });
}

test("Atlas cursor and target take whole positions within the sequence", async ({
	page,
}) => {
	await inspect(page, "ACGU");
	const cursor = page.getByLabel("Nucleotide cursor");
	const tracks = page.getByRole("slider", { name: /Cursor on the tracks/ });
	await cursor.fill("3.5");
	await expect(cursor).toHaveValue("4");
	await expect(tracks).toHaveAttribute("aria-valuenow", "4");
	await expect(page.getByText("Nucleotide 4", { exact: true })).toBeVisible();
	await cursor.fill("0");
	await expect(cursor).toHaveValue("1");
	await cursor.fill("12");
	await expect(cursor).toHaveValue("4");
	// Not a number: ignored while typing, and the field shows the cursor again when it loses focus.
	await cursor.fill("");
	await cursor.blur();
	await expect(cursor).toHaveValue("4");
	await expect(tracks).toHaveAttribute("aria-valuenow", "4");
	const target = page.getByLabel("Attention target");
	await target.fill("2.4");
	await expect(target).toHaveValue("2");
	await expect(
		page.getByText("Attention 4 → 2", { exact: true }),
	).toBeVisible();
});

test("the row-maximum key says it shows the cursor's row only", async ({
	page,
}) => {
	await inspect(page, "ACGU");
	await page.getByLabel("Attention color scale").selectOption("row");
	await expect(
		page.getByText(
			"Each query row is scaled to its own maximum; this key shows row 1 only.",
		),
	).toBeVisible();
	await page.getByLabel("Nucleotide cursor").fill("3");
	await expect(page.getByText(/this key shows row 3 only\./)).toBeVisible();
	await page.getByLabel("Attention color scale").selectOption("matrix");
	await expect(page.getByText(/this key shows row/)).toHaveCount(0);
	await expect(page.getByText(/Ink is 0 or near 0/)).toBeVisible();
});

test("a 1,022-nt attention map is max-pooled, and a click picks the strongest cell", async ({
	page,
}) => {
	// A 1,022 × 1,022 result is larger than the localStorage quota the fixture stores jobs in; keep it in memory.
	await page.addInitScript(() => {
		const memory = new Map<string, string>();
		const set = Storage.prototype.setItem;
		const get = Storage.prototype.getItem;
		Storage.prototype.setItem = function (key: string, value: string) {
			try {
				set.call(this, key, value);
				memory.delete(key);
			} catch {
				memory.set(key, value);
			}
		};
		Storage.prototype.getItem = function (key: string) {
			return memory.has(key) ? (memory.get(key) ?? null) : get.call(this, key);
		};
	});
	const n = 1022;
	let a = 3;
	const sequence = Array.from({ length: n }, () => {
		a = (Math.imul(a, 1103515245) + 12345) >>> 0;
		return "ACGU"[a >>> 30];
	}).join("");
	// One annotated pair, 121–841. The fixture gives a pair the strongest attention in its row.
	const structure = Array.from({ length: n }, (_, i) =>
		i === 120 ? "(" : i === 840 ? ")" : ".",
	).join("");
	await inspect(page, sequence, structure, { rich: true });
	const badge = page.getByText(/^Max-pooled \d+ × \d+$/);
	await expect(badge).toBeVisible();
	const factor = Number(/(\d+) ×/.exec((await badge.textContent()) ?? "")?.[1]);
	expect(factor).toBeGreaterThan(1);
	const grid = page.getByRole("button", {
		name: "Attention matrix cell selection",
	});
	expect(
		await grid
			.locator("canvas")
			.evaluate((c) => (c as HTMLCanvasElement).width),
	).toBe(Math.ceil(n / factor));
	await grid.scrollIntoViewIfNeeded();
	// A whole-pixel point on the pair's block, preferably not over the pair's own cell, so the pick is the pool's.
	const point = await grid.evaluate(
		(el, { n, factor }) => {
			const r = el.getBoundingClientRect();
			const find = (start: number, length: number, cell: number) => {
				let fallback: number | null = null;
				for (let c = Math.ceil(start); c < start + length; c++) {
					const at = Math.floor(((c - start) / length) * n);
					if (Math.floor(at / factor) !== Math.floor(cell / factor)) continue;
					if (at !== cell) return c;
					fallback = c;
				}
				return fallback;
			};
			return { x: find(r.left, r.width, 840), y: find(r.top, r.height, 120) };
		},
		{ n, factor },
	);
	if (point.x == null || point.y == null)
		throw Error("No screen pixel over the pair's block");
	await page.mouse.click(point.x, point.y);
	await expect(page.getByLabel("Nucleotide cursor")).toHaveValue("121");
	await expect(page.getByLabel("Attention target")).toHaveValue("841");
	// Arrow keys still move one nucleotide.
	await grid.press("ArrowDown");
	await expect(page.getByLabel("Nucleotide cursor")).toHaveValue("122");
});

const tRNA =
	"GCGGAUUUAGCUCAGUUGGGAGAGCGCCAGACUGAAGAUCUGGAGGUCCUGUGUUCGAUCCACAGAAUUCGCACCA";

function evidenceCards(page: Page) {
	return page
		.locator("section", {
			has: page.getByRole("heading", { name: "Concept evidence" }),
		})
		.locator("article");
}

test("evidence marks the selected fit and labels the other candidates by rank", async ({
	page,
}) => {
	await inspect(page, tRNA, "", { rich: true });
	await expect(
		page.getByText(
			/ranks a concept's candidate features by validation AUPRC among the 20 with the highest training AUPRC; rank 1 is the selected fit/,
		),
	).toBeVisible();
	const cards = evidenceCards(page);
	await expect(cards).toHaveCount(2);
	// The fixture's Internal loop candidate has the higher test AUPRC; the selected fit still comes first.
	await expect(cards.nth(0).getByRole("heading")).toHaveText("Hairpin");
	await expect(cards.nth(0)).toContainText("Selected fit · rank 1 of 5");
	await expect(cards.nth(1).getByRole("heading")).toHaveText("Internal loop");
	await expect(cards.nth(1)).toContainText("Candidate · rank 3 of 5");
	await expect(cards.nth(1)).toContainText(
		"Not the selected fit for Internal loop: the Atlas selected feature #1187.",
	);
	await expect(cards.nth(1)).not.toContainText("Selected fit");
	for (const i of [0, 1])
		for (const label of ["Training AUPRC", "Validation AUPRC", "Test AUPRC"])
			await expect(
				cards.nth(i).getByText(label, { exact: true }),
			).toBeVisible();
	await expect(cards.nth(1).getByTitle("0.6418")).toBeVisible();
	await expect(cards.nth(1).getByTitle("0.9306")).toBeVisible();
});

test("evidence is shown in rank order whatever order it arrives in", async ({
	page,
}) => {
	await page.addInitScript(installFixture, { rich: true });
	await page.goto("/#atlas");
	await expect(
		page.getByRole("combobox", { name: "Feature", exact: true }),
	).not.toHaveValue("");
	await page.evaluate(() => {
		type Invoke = (c: string, a?: Record<string, unknown>) => Promise<unknown>;
		const internals = (
			window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } }
		).__TAURI_INTERNALS__;
		const invoke = internals.invoke;
		internals.invoke = async (command, args) => {
			const out = (await invoke(command, args)) as {
				result?: { evidence?: unknown[] };
			} | null;
			out?.result?.evidence?.reverse();
			return out;
		};
	});
	await page.getByLabel("Atlas RNA sequence").fill(tRNA);
	await page.getByRole("button", { name: "Inspect feature" }).click();
	const cards = evidenceCards(page);
	await expect(cards).toHaveCount(2, { timeout: 20_000 });
	await expect(cards.nth(0)).toContainText("Selected fit · rank 1 of 5");
	await expect(cards.nth(1)).toContainText("Candidate · rank 3 of 5");
});

test("evidence without a rank says its rank is unknown", async ({ page }) => {
	// The plain fixture answers like a result saved before ranks were recorded.
	await inspect(page, "ACGU");
	const card = evidenceCards(page).first();
	await expect(card).toContainText("Rank unknown");
	await expect(card).toContainText("This evidence does not record its rank.");
	await expect(card).not.toContainText("Selected fit");
	await expect(card.getByText("Unknown", { exact: true })).toHaveCount(2);
});
