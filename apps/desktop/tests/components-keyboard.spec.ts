import { expect, type Locator, type Page, test } from "@playwright/test";
import { parseColour } from "../src/design-system/colour";
import { hold } from "./clock";
import {
	DEV,
	focused,
	openGallery,
	ring,
	section,
	type sections,
} from "./components-page";

// Each component of the gallery operated with the keyboard alone, with real key events, and where focus lands afterwards
// (docs/design/design-system.md section 8, docs/design/workspace-interaction.md section 11). The dark panel is used throughout:
// nothing here depends on the theme.

test.use({ baseURL: DEV });
test.setTimeout(60_000);

const DARK = "Dark theme" as const;

/** Press a key, then wait for focus to land where it should: a key that arrives before the last move has landed is lost. */
async function step(page: Page, key: string, text: string) {
	await page.keyboard.press(key);
	await expect
		.poll(() => focused(page), { message: `${key} → ${text}` })
		.toMatchObject({ text: expect.stringContaining(text) });
}
const tooltip = (page: Page) => page.getByRole("tooltip");
// The page behind an open menu or dialog is hidden from assistive technology, so this reads the output by structure.
const said = (page: Page, title: (typeof sections)[number]) =>
	page
		.locator(
			`section[aria-label="${DARK}"] section[aria-label="${title}"] [role="status"][aria-label="Last action"]`,
		)
		.first();

test.describe("reference chips and peeks", () => {
	test("a chip is one focus stop, and Enter is a click", async ({ page }) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const chip = chips.getByRole("button", { name: "RNA-001:35–52" }).first();
		await chip.focus();
		await page.keyboard.press("Enter");
		await expect(said(page, "Reference chips")).toHaveText(
			"Last action: opened RNA-001:35–52",
		);
		await page.keyboard.press("Tab");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				tag: "button",
				text: expect.stringContaining("Figure-2"),
			});
	});

	test("every chip that can be read opens what it points at, at the version it holds; Last action says which", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const button = (name: string) =>
			chips.getByRole("button", { name, exact: true }).first();
		const last = said(page, "Reference chips");
		// Neighbours differ, so that a chip that did nothing would leave the previous words standing.
		const cases: [string, string][] = [
			["RNA-001:35–52", "opened RNA-001:35–52"],
			[
				"Figure-2, older, version 2, now version 4",
				"opened Figure-2 at version 2, read-only",
			],
			["RNA-004 pair G3·C21", "opened RNA-004 pair G3·C21"],
			[
				"Figure-2, removed, version 2 kept",
				"opened Figure-2 at version 2, read-only",
			],
			[
				"Run 7, older, version 1, now version 2",
				"opened Run 7 at version 1, read-only",
			],
			[
				"Current selection, RNA-001:35–52, follows what you select",
				"opened RNA-001:35–52",
			],
			["RNA-001 Stem 3 · v1", "opened RNA-001 Stem 3 · v1"],
			["Agent 1 marked RNA-001:35–52", "opened RNA-001:35–52"],
			["RNA-007:35–52", "opened RNA-007:35–52"],
		];
		for (const [name, words] of cases) {
			// The last chip's words equal the one before: put something else there first.
			await chips
				.getByRole("button", { name: "Look for notes.md again" })
				.click();
			await expect(last).toHaveText("Last action: looked for notes.md again");
			await button(name).click();
			await expect(last, name).toHaveText(`Last action: ${words}`);
		}
		// With the keyboard: Enter on a stale chip.
		await button("Figure-2, older, version 2, now version 4").focus();
		await page.keyboard.press("Enter");
		await expect(last).toHaveText(
			"Last action: opened Figure-2 at version 2, read-only",
		);
	});

	test("a chip that cannot be read shows its peek when it is activated, and holds it until Escape, a press elsewhere or focus leaving", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const gone = chips.getByRole("button", {
			name: "Figure-2, version 2 not kept",
			exact: true,
		});
		const missing = chips.getByRole("button", {
			name: "notes.md, file not found",
			exact: true,
		});
		// Focus put there by script opens nothing; Enter shows it at once, and the pointer elsewhere does not close it.
		await gone.focus();
		await expect(tooltip(page)).toHaveCount(0);
		// It is a disclosure: it says whether its peek is open, and which element the peek is (it exists only while open).
		await expect(gone).toHaveAttribute("aria-expanded", "false");
		await expect(gone).not.toHaveAttribute("aria-controls");
		await page.keyboard.press("Enter");
		await expect(tooltip(page)).toBeVisible();
		await expect(gone).toHaveAttribute("aria-expanded", "true");
		const peekId = await tooltip(page).getAttribute("id");
		expect(peekId).toBeTruthy();
		await expect(gone).toHaveAttribute("aria-controls", peekId ?? "");
		await expect(tooltip(page)).toContainText("was not kept");
		await page.mouse.move(2, 2);
		await page.waitForTimeout(600);
		await expect(tooltip(page)).toBeVisible();
		// It never takes focus.
		await expect.poll(() => focused(page)).toMatchObject({ tag: "button" });

		// Escape closes it, and focus stays on the chip; activating again is asking again.
		await page.keyboard.press("Escape");
		await expect(tooltip(page)).toHaveCount(0);
		await expect(gone).toBeFocused();
		await expect(gone).toHaveAttribute("aria-expanded", "false");
		await expect(gone).not.toHaveAttribute("aria-controls");
		await page.keyboard.press("Enter");
		await expect(tooltip(page)).toBeVisible();
		// Activating it once more closes it.
		await page.keyboard.press("Enter");
		await expect(tooltip(page)).toHaveCount(0);
		await expect(gone).toHaveAttribute("aria-expanded", "false");

		// A press elsewhere closes it.
		await missing.click();
		await expect(tooltip(page)).toBeVisible();
		await expect(tooltip(page)).toContainText("Studio cannot find notes.md");
		await page.mouse.click(2, 2);
		await expect(tooltip(page)).toHaveCount(0);

		// Focus leaving closes it, and only one peek is open at a time.
		await missing.focus();
		await page.keyboard.press("Enter");
		await expect(tooltip(page)).toBeVisible();
		await page.keyboard.press("Shift+Tab");
		// The chip it goes to opens its own peek a moment later, so it is this chip that is asked.
		await expect(missing).toHaveAttribute("aria-expanded", "false");
		await gone.focus();
		await page.keyboard.press("Enter");
		await expect(tooltip(page)).toHaveCount(1);
	});

	test("a kept selection looks and reads kept: the glyph goes, the pin is filled, and it keeps one name", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const following = chips.getByRole("button", {
			name: "Current selection, RNA-001:35–52, follows what you select",
			exact: true,
		});
		const shell = (button: Locator) =>
			button.locator('xpath=ancestor::*[@data-slot="ref-chip"]');
		const pin = chips.getByRole("button", { name: "Keep this selection" });
		// The glyph that says it follows: another one than the kind's, which the kept chip has.
		const glyph = (button: Locator) =>
			button.locator("svg").first().getAttribute("class");
		const filled = () =>
			pin.locator("svg").evaluate((el) => getComputedStyle(el).fill);

		// The glyph says that it follows; the words are in its name.
		await expect(following).toHaveText("RNA-001:35–52");
		await expect(shell(following)).toHaveAttribute("data-following", "true");
		const follows = await glyph(following);
		expect(follows).toMatch(/lucide-/);
		await expect(pin).toHaveAttribute("aria-pressed", "false");
		expect(await filled()).toBe("none");

		await pin.click();
		const kept = chips.getByRole("button", {
			name: "RNA-001:35–52, kept",
			exact: true,
		});
		await expect(kept).toBeVisible();
		await expect(kept).not.toContainText("Selection");
		await expect(shell(kept)).not.toHaveAttribute("data-following");
		expect(await glyph(kept)).not.toBe(follows);
		// One name for the pin, in both states, and its state in aria-pressed; the glyph is filled while it keeps.
		await expect(pin).toHaveAttribute("aria-pressed", "true");
		await expect(
			chips.getByRole("button", { name: "Keep this selection", exact: true }),
		).toHaveCount(1);
		expect(await filled()).not.toBe("none");
		// Its remove button names the range, not the words that are gone.
		await expect(
			shell(kept).getByRole("button", {
				name: "Remove RNA-001:35–52 from the message",
			}),
		).toBeVisible();

		await pin.click();
		await expect(following).toBeVisible();
		await expect(pin).toHaveAttribute("aria-pressed", "false");
	});

	test("the pin and the remove button are 4 px apart", async ({ page }) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const chip = chips.locator('[data-slot="ref-chip"]').filter({
			has: page.getByRole("button", { name: "Keep this selection" }),
		});
		const [pin, remove] = await Promise.all([
			chip.getByRole("button", { name: "Keep this selection" }).boundingBox(),
			chip.getByRole("button", { name: /^Remove / }).boundingBox(),
		]);
		expect(pin && remove).toBeTruthy();
		if (pin && remove) expect(remove.x - (pin.x + pin.width)).toBeCloseTo(4, 0);
	});

	test("a peek opens when a navigation key brings focus, never takes focus, and Escape closes it for good", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const chip = chips.getByRole("button", { name: "RNA-007:35–52" });

		// Focus put there by script (what a closing menu does) opens nothing.
		await chip.focus();
		await page.waitForTimeout(500);
		await expect(tooltip(page)).toHaveCount(0);

		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await expect(tooltip(page)).toBeVisible();
		await expect(tooltip(page)).toContainText("Attached as a link, not a copy");
		await expect(chip).toHaveAttribute("aria-describedby", /.+/);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("RNA-007"),
			});

		await page.keyboard.press("Escape");
		await expect(tooltip(page)).toHaveCount(0);
		await page.waitForTimeout(500);
		await expect(tooltip(page)).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("RNA-007"),
			});

		// Until focus has moved on: away and back.
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await expect(tooltip(page)).toBeVisible();
		// And it closes when focus moves under it.
		await page.keyboard.press("Shift+Tab");
		await expect(tooltip(page)).toHaveCount(0);
	});

	test("a hover peek is not there 120 ms after the pointer arrived, and is there once the delay has passed", async ({
		page,
	}) => {
		await openGallery(page);
		const chip = section(page, DARK, "Reference chips").getByRole("button", {
			name: "RNA-007:35–52",
		});
		await chip.hover();
		await page.waitForTimeout(120);
		await expect(tooltip(page)).toHaveCount(0);
		await expect(tooltip(page)).toBeVisible();
	});

	test("a peek closes when the page scrolls it away from its anchor, and when a press lands on the anchor", async ({
		page,
	}) => {
		await openGallery(page);
		const chip = section(page, DARK, "Reference chips").getByRole("button", {
			name: "RNA-007:35–52",
		});
		// Opened by the keyboard, so that the pointer has nothing to do with closing it.
		await chip.focus();
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await expect(tooltip(page)).toBeVisible();
		await page.mouse.wheel(0, 240);
		await expect(tooltip(page)).toHaveCount(0);
		// The scrolling goes on for a moment; what follows starts when it has stopped.
		await page.waitForTimeout(500);

		// Opened by the pointer: pressing on the chip is acting on it, and the peek gets out of the way at the press.
		await chip.hover();
		await expect(tooltip(page)).toBeVisible();
		await page.mouse.down();
		await expect(tooltip(page)).toHaveCount(0);
		await page.mouse.up();
	});

	test("Escape on a peek in a dialog closes the peek, and the dialog stays until the next Escape", async ({
		page,
	}) => {
		await openGallery(page);
		// Removing a reference has no dialog (the chip goes at once, and the host offers Undo); sending a message with a reference the
		// agent cannot read asks, and its sentence holds that chip with its peek.
		await section(page, DARK, "Confirm dialog")
			.getByRole("button", { name: "Send with a reference…" })
			.click();
		const dialog = page.getByRole("alertdialog", {
			name: "Send with a reference the agent cannot read?",
		});
		await expect(dialog).toBeVisible();
		const chip = dialog.getByRole("button", {
			name: "Figure-2, version 2 not kept",
		});
		await chip.hover();
		await expect(tooltip(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(tooltip(page)).toHaveCount(0);
		await expect(dialog).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
	});

	test("a peek opens on hover after a delay, is a real surface the pointer can rest on, and goes when the pointer does", async ({
		page,
	}) => {
		await openGallery(page);
		const chip = section(page, DARK, "Reference chips").getByRole("button", {
			name: "RNA-007:35–52",
		});
		await chip.hover();
		await expect(tooltip(page)).toHaveCount(0);
		await expect(tooltip(page)).toBeVisible();
		expect(
			await tooltip(page).evaluate((el) => getComputedStyle(el).pointerEvents),
		).toBe("auto");

		const card = await tooltip(page).boundingBox();
		if (!card) throw new Error("the peek has no box");
		const x = card.x + card.width / 2;
		const y = card.y + 20;
		await page.mouse.move(x, y, { steps: 8 });
		await page.waitForTimeout(500);
		await expect(tooltip(page)).toBeVisible();
		// What is under the pointer is the card, and it is not hidden behind a chip's remove button.
		expect(
			await page.evaluate(
				([px, py]) =>
					document.elementFromPoint(px, py)?.closest('[role="tooltip"]') !==
					null,
				[x, y],
			),
		).toBe(true);
		// It did not take focus when it opened, and the pointer being on it did not give it focus.
		await expect.poll(() => focused(page)).toBeNull();

		await page.mouse.move(2, 2, { steps: 6 });
		await expect(tooltip(page)).toHaveCount(0);
	});

	test("a press on the peek never reaches what lies under it, and its text can be selected and copied", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const tray = chips.locator("section").filter({
			has: page.getByRole("heading", { name: "Attached to this message" }),
		});
		const hidden = tray.getByRole("button", {
			name: "Remove RNA-001:35–52 from the message",
		});
		await expect(tray.getByRole("listitem")).toHaveCount(3);
		const chip = chips.getByRole("button", { name: "RNA-007:35–52" });
		// At the lower edge, where a slow page can leave it, the peek would open over it and not cover the button.
		await chip.evaluate((at) => at.scrollIntoView({ block: "center" }));
		await chip.hover();
		await expect(tooltip(page)).toBeVisible();
		let [x, y] = [0, 0];
		// The two are measured one after the other, and the page may still scroll the chip into view.
		await expect(async () => {
			const card = await tooltip(page).boundingBox();
			if (!card) throw new Error("the peek has no box");
			const under = await hidden.boundingBox();
			if (!under) throw new Error("the tray's remove button has no box");
			x = under.x + under.width / 2;
			y = under.y + under.height / 2;
			// The peek covers the hidden button: this is the case the reader found, so the test must be in it.
			expect(x).toBeGreaterThan(card.x);
			expect(x).toBeLessThan(card.x + card.width);
			expect(y).toBeGreaterThan(card.y);
			expect(y).toBeLessThan(card.y + card.height);
		}).toPass({ timeout: 5000 });

		await page.mouse.move(x, y, { steps: 8 });
		await page.mouse.click(x, y);
		await page.waitForTimeout(300);
		// Nothing was removed, and the peek is still there: a press on it is not a press elsewhere.
		await expect(tray.getByRole("listitem")).toHaveCount(3);
		await expect(tooltip(page)).toBeVisible();

		// A line of the card can be selected: a triple click selects it, and the selection is the card's text.
		const path = tooltip(page).getByText("data/rfam-pilot.csv · row 1");
		expect(await path.evaluate((el) => getComputedStyle(el).userSelect)).toBe(
			"text",
		);
		await path.click({ clickCount: 3 });
		const selected = await page.evaluate(() =>
			window.getSelection()?.toString(),
		);
		expect(selected).toContain("data/rfam-pilot.csv");
		await expect(tooltip(page)).toBeVisible();
		expect(await focused(page)).not.toBeNull();

		// A press anywhere else closes it, and Escape closes it with focus where it was.
		await page.mouse.click(2, 2);
		await expect(tooltip(page)).toHaveCount(0);
	});

	test("a press inside a held peek gives focus back to its chip, so that Tab goes on from the chip and the peek closes; the text stays selected", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const gone = chips.getByRole("button", {
			name: "Figure-2, version 2 not kept",
			exact: true,
		});
		await gone.focus();
		await page.keyboard.press("Enter");
		await expect(tooltip(page)).toBeVisible();
		// A triple click on a line of the card selects it.
		await tooltip(page).locator("p").last().click({ clickCount: 3 });
		expect(
			await page.evaluate(() => window.getSelection()?.toString()),
		).toContain("Version 2 was not kept");
		// The card did not keep the focus, and nothing went to the page: the chip has it, and the peek is still open.
		await expect(gone).toBeFocused();
		await expect(tooltip(page)).toBeVisible();
		// Tab goes on from the chip (to the next chip), not from the end of the page; focus leaving closes the peek. (The next chip
		// opens its own a moment later.)
		await page.keyboard.press("Tab");
		await expect(
			chips.getByRole("button", { name: "notes.md, file not found" }),
		).toBeFocused();
		await expect(gone).toHaveAttribute("aria-expanded", "false");

		// The same for a peek the pointer opened: a press in it hands focus to its chip.
		const hover = chips.getByRole("button", { name: "RNA-007:35–52" });
		await hover.hover();
		await expect(tooltip(page)).toBeVisible();
		await tooltip(page).getByText("data/rfam-pilot.csv · row 1").click();
		await expect(hover).toBeFocused();
		await expect(tooltip(page)).toBeVisible();
	});

	test("Escape on a peek that the pointer is holding opens no peek for the chip that was under it, until the pointer moves", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const tray = chips.locator("section").filter({
			has: page.getByRole("heading", { name: "Attached to this message" }),
		});
		// The card of this chip covers a chip of the tray: the case the operator found.
		const under = tray.getByRole("button", {
			name: "RNA-001:35–52",
			exact: true,
		});
		await chips.getByRole("button", { name: "RNA-007:35–52" }).hover();
		await expect(tooltip(page)).toBeVisible();
		const card = await tooltip(page).boundingBox();
		const chip = await under.boundingBox();
		if (!card || !chip) throw new Error("no box");
		const x = chip.x + chip.width / 2;
		const y = chip.y + chip.height / 2;
		expect(x).toBeGreaterThan(card.x);
		expect(x).toBeLessThan(card.x + card.width);
		expect(y).toBeGreaterThan(card.y);
		expect(y).toBeLessThan(card.y + card.height);
		// The pointer goes onto the card (it is above the tray's chip), which stays open; Escape takes it away.
		await page.mouse.move(x, y, { steps: 8 });
		await page.waitForTimeout(400);
		await expect(tooltip(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(tooltip(page)).toHaveCount(0);
		// The pointer has not moved: it is under the tray's chip now, and that chip's peek stays shut.
		await page.waitForTimeout(700);
		await expect(tooltip(page)).toHaveCount(0);
		await page.mouse.move(x + 1, y, { steps: 2 });
		await page.waitForTimeout(500);
		await expect(tooltip(page)).toHaveCount(0);
		// The pointer moves: that is pointing at the chip again.
		await page.mouse.move(x + 8, y + 2, { steps: 4 });
		await expect(tooltip(page)).toBeVisible();
		await expect(tooltip(page)).toContainText("RNA-001:35–52");
	});

	test("what assistive technology hears is one short sentence, with no heading in the peek, and an error or a load is told", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const chip = chips.getByRole("button", { name: "RNA-001", exact: true });
		// The description is there before the peek opens: one sentence of facts, without the sequence and the structure.
		await expect(chip).toHaveAccessibleDescription(
			"Record, version 3. Last changed by Agent 1, 2 min ago.",
		);
		await chip.hover();
		await expect(tooltip(page)).toBeVisible();
		await expect(chip).toHaveAccessibleDescription(
			"Record, version 3. Last changed by Agent 1, 2 min ago.",
		);
		// The card shows the sequence and the structure and the name of the right record; they are not in the description.
		await expect(tooltip(page)).toContainText("RNA-001 · tRNA-Phe");
		await expect(tooltip(page)).not.toContainText("RNA-008");
		await expect(tooltip(page).getByRole("heading")).toHaveCount(0);
		await expect(
			tooltip(page).locator('[data-slot="peek-preview"]'),
		).toHaveAttribute("aria-hidden", "true");
		const description = await chip.evaluate((el) =>
			[
				...(el.getAttribute("aria-describedby") ?? "")
					.split(" ")
					.map((id) => document.getElementById(id)?.textContent ?? ""),
			].join(" "),
		);
		expect(description.length).toBeLessThan(80);
		expect(description).not.toContain("GCGG");

		// A state that is not current is in the chip's name and not said again: the description is the kind, the last change, and
		// for a chip the agent cannot read, what that means for it (a state read twice was a finding).
		const stale = chips
			.locator("button[aria-describedby]")
			.filter({ hasText: /^Figure-2.*older/ })
			.first();
		await expect(stale).toHaveAccessibleName(
			"Figure-2, older, version 2, now version 4",
		);
		await expect(stale).toHaveAccessibleDescription(
			"Artifact. Last changed by you, yesterday.",
		);
		await expect(
			chips.getByRole("button", { name: "Figure-2, version 2 not kept" }),
		).toHaveAccessibleDescription(
			"Artifact. Last changed by you, yesterday. The agent cannot read it. Attach the current version.",
		);
		await expect(
			chips.getByRole("button", { name: "notes.md, file not found" }),
		).toHaveAccessibleDescription(
			"File. Last changed by you, yesterday. The agent cannot read it.",
		);
		// Only a chip that opens its peek on activation is a disclosure; the others say nothing of the kind.
		await expect(chip).not.toHaveAttribute("aria-expanded");
		await expect(chip).not.toHaveAttribute("aria-controls");
		// The descriptions are `hidden`, not visually hidden: aria-describedby reads them, and a screen reader's browse mode
		// does not read them as loose sentences at the end of the page.
		const loose = await page.evaluate(() => {
			const spans = [
				...document.querySelectorAll('[id$="-description"]'),
			] as HTMLElement[];
			return {
				count: spans.length,
				notHidden: spans.filter((el) => !el.hidden).length,
				srOnly: spans.filter((el) => el.classList.contains("sr-only")).length,
			};
		});
		expect(loose.count).toBeGreaterThan(10);
		expect(loose).toMatchObject({ notHidden: 0, srOnly: 0 });
		// A reference that matches nothing has no facts to say: nothing could make a kind or a last change true of it.
		await expect(
			chips.getByRole("button", {
				name: "RNA-009:1–20, not found in this project",
			}),
		).toHaveAccessibleDescription("The agent cannot read it.");

		// Loading is a status, and a failure is an alert.
		await page.mouse.move(2, 2, { steps: 4 });
		const loads = section(page, DARK, "Peek card").getByRole("button", {
			name: "A peek that loads",
		});
		// It is ready 600 ms after the pointer has come, and a slow machine can have both at once: whoever comes again sees it load again.
		await page.evaluate(() => {
			new MutationObserver(() => {
				if (document.querySelector("[role=tooltip] [role=status]"))
					document.body.dataset.loaded = "told";
			}).observe(document.body, { subtree: true, childList: true });
		});
		await expect(async () => {
			await page.mouse.move(2, 2, { steps: 4 });
			await expect(tooltip(page)).toHaveCount(0);
			await loads.hover();
			await expect(page.locator("body[data-loaded]")).toHaveCount(1, {
				timeout: 2000,
			});
		}).toPass({ timeout: 30_000 });
		await expect(loads).toHaveAccessibleDescription(
			/Loading the preview\.$|Last changed by Agent 1, 2 min ago\.$/,
		);
	});

	test("focus that scrolls the page still opens the peek where the chip comes to rest", async ({
		page,
	}) => {
		await openGallery(page);
		const chip = section(page, DARK, "Reference chips").getByRole("button", {
			name: "RNA-007:35–52",
		});
		await chip.focus();
		// Away and back, with the chip scrolled out of sight before Tab brings it back (so that Tab scrolls the page).
		await page.keyboard.press("Shift+Tab");
		await page.evaluate(() => window.scrollTo(0, 0));
		const before = await page.evaluate(() => window.scrollY);
		await page.keyboard.press("Tab");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: expect.stringContaining("RNA-007") });
		expect(await page.evaluate(() => window.scrollY)).not.toBe(before);
		await expect(tooltip(page)).toBeVisible();
		await page.waitForTimeout(400);
		await expect(tooltip(page)).toBeVisible();
		// It is where the chip is now, not where it was before the page scrolled.
		const [anchorBox, cardBox] = await Promise.all([
			chip.boundingBox(),
			tooltip(page).boundingBox(),
		]);
		if (!anchorBox || !cardBox) throw new Error("no box");
		const gap = Math.min(
			Math.abs(cardBox.y - (anchorBox.y + anchorBox.height)),
			Math.abs(anchorBox.y - (cardBox.y + cardBox.height)),
		);
		expect(gap).toBeLessThan(12);
		// The person scrolling does close it.
		await page.mouse.wheel(0, 120);
		await expect(tooltip(page)).toHaveCount(0);
	});

	test("after a menu closes, a pointer resting on its trigger does not open the peek until it has left and come back", async ({
		page,
	}) => {
		await openGallery(page);
		const button = section(page, DARK, "Peek card").getByRole("button", {
			name: "Resource with a peek and a menu",
		});
		await button.click();
		const menu = page.getByRole("menu", { name: "Resource actions" });
		await expect(menu).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		// The pointer has not moved: it rests on the trigger.
		await page.waitForTimeout(800);
		await expect(tooltip(page)).toHaveCount(0);
		await page.mouse.move(2, 2, { steps: 4 });
		await button.hover();
		await expect(tooltip(page)).toBeVisible();
	});

	test("only one peek is open: opening another closes the first", async ({
		page,
	}) => {
		await openGallery(page);
		const chip = section(page, DARK, "Reference chips").getByRole("button", {
			name: "RNA-007:35–52",
		});
		await chip.focus();
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await expect(tooltip(page)).toHaveCount(1);
		await expect(tooltip(page)).toContainText("RNA-007:35–52");
		// Another one opens by hover while this one is open by focus.
		await section(page, DARK, "Peek card")
			.getByRole("button", { name: "RNA-008 peek" })
			.hover();
		await expect(tooltip(page)).toContainText("RNA-008");
		await expect(tooltip(page)).toHaveCount(1);
	});

	test("a peek that is held does not stay when another opens: one peek at a time, whichever way each was opened", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const gone = chips.getByRole("button", {
			name: "Figure-2, version 2 not kept",
			exact: true,
		});
		const missing = chips.getByRole("button", {
			name: "notes.md, file not found",
			exact: true,
		});
		const hover = chips.getByRole("button", { name: "RNA-007:35–52" });

		// Both chips are in the window before anything opens: pointing at one must not scroll the page, since a scroll that moves a
		// peek's anchor closes the peek, and that would be what closed the held one here.
		await chips.scrollIntoViewIfNeeded();
		for (const chip of [gone, hover, missing]) {
			const box = await chip.boundingBox();
			const height = await page.evaluate(() => window.innerHeight);
			expect(box && box.y >= 0 && box.y + box.height <= height).toBe(true);
		}

		// Held by activating a chip that cannot be read; then the pointer comes to another chip, which opens its own peek.
		await gone.focus();
		await page.keyboard.press("Enter");
		await expect(tooltip(page)).toContainText("was not kept");
		await expect(gone).toHaveAttribute("aria-expanded", "true");
		await hover.hover();
		await expect(tooltip(page)).toContainText("RNA-007");
		await expect(tooltip(page)).toHaveCount(1);
		await expect(gone).toHaveAttribute("aria-expanded", "false");

		// And the other way: a peek the pointer opened, then a chip that cannot be read is activated, and holds its own.
		await missing.click();
		await expect(tooltip(page)).toContainText("Studio cannot find notes.md");
		await expect(tooltip(page)).toHaveCount(1);
		await expect(missing).toHaveAttribute("aria-expanded", "true");
		// Held by one chip, then by the other: still one.
		await gone.click();
		await expect(tooltip(page)).toContainText("was not kept");
		await expect(tooltip(page)).toHaveCount(1);
		await expect(missing).toHaveAttribute("aria-expanded", "false");
	});

	test("a press, a double press and a secondary press on a peek's card do not reach what holds the chip", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const line = said(page, "Reference chips");
		const holder = chips.locator('[data-slot="acts-on-click"]');
		const chip = holder.getByRole("button", { name: "RNA-009:5–12" });
		await expect(line).toHaveText("Last action: none");
		// Point at the chip: a card opens, drawn outside the holder, and a press on it is the card's.
		await chip.hover();
		await expect(tooltip(page)).toBeVisible();
		const card = tooltip(page).getByText("data/rfam-pilot.csv · row 1");
		await card.click();
		await card.dblclick();
		await card.click({ button: "right" });
		// The card heard them, and the message did not: nothing was said, and the card is still there.
		await expect(tooltip(page)).toBeVisible();
		await expect(line).toHaveText("Last action: none");
		// The holder does act on a click of its own, on its words and not on the chip: it is not a holder that listens to nothing.
		await page.mouse.click(2, 2);
		await expect(tooltip(page)).toHaveCount(0);
		await holder.getByText("A message that opens on a click:").click();
		await expect(line).toHaveText("Last action: opened the message");
	});

	test("a peek that opens loading is placed again when its preview arrives, and does not grow over its anchor", async ({
		page,
	}) => {
		// The clock is held once the page is there: the preview arrives when the test says so, and not while it still looks at the
		// card that loads.
		await page.clock.install();
		await openGallery(page);
		await hold(page);
		const loads = section(page, DARK, "Peek card").getByRole("button", {
			name: "A peek that loads",
		});
		// At the bottom of the window, so that the card goes above the button.
		await loads.evaluate((el) => el.scrollIntoView({ block: "end" }));
		await page.clock.runFor(1000);
		await loads.hover();
		await page.clock.runFor(500);
		await expect(tooltip(page).getByRole("status")).toBeVisible();
		const rects = async () => {
			const [button, card] = await Promise.all([
				loads.boundingBox(),
				tooltip(page).boundingBox(),
			]);
			if (!button || !card) throw new Error("no box");
			return { button, card };
		};
		const loading = await rects();
		expect(loading.card.y + loading.card.height).toBeLessThanOrEqual(
			loading.button.y,
		);
		await page.clock.runFor(500);
		await expect(
			tooltip(page).locator('[data-slot="peek-preview"]'),
		).toBeVisible();
		const ready = await rects();
		expect(ready.card.height).toBeGreaterThan(loading.card.height);
		// Still above the button, not over it.
		expect(ready.card.y + ready.card.height).toBeLessThanOrEqual(
			ready.button.y,
		);
		expect(ready.card.y).toBeGreaterThanOrEqual(0);
	});

	test("after Escape a hover peek stays closed until the pointer has left and come back", async ({
		page,
	}) => {
		// The page's own clock, which runs as usual and can be jumped forward: a pause is a jump over the time in which a timer
		// that was set would fire, and not a stretch of real time that a busy machine can stretch or squeeze.
		await page.clock.install();
		await openGallery(page);
		const chip = section(page, DARK, "Reference chips").getByRole("button", {
			name: "RNA-007:35–52",
		});
		await chip.hover();
		await expect(tooltip(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(tooltip(page)).toHaveCount(0);
		await page.clock.fastForward(600);
		await expect(tooltip(page)).toHaveCount(0);
		// A pixel of movement inside the chip is not the pointer having come back.
		const box = await chip.boundingBox();
		if (!box) throw new Error("the chip has no box");
		await page.mouse.move(box.x + box.width / 2 + 1, box.y + box.height / 2, {
			steps: 2,
		});
		await page.clock.fastForward(500);
		await expect(tooltip(page)).toHaveCount(0);
		// Nor is ten pixels: past the few that the first Escape holds the pointer to, it is the Escape itself (that the person
		// asked for the peek to go) that keeps the peek closed while the pointer is still on the chip.
		await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2, {
			steps: 3,
		});
		await page.clock.fastForward(500);
		await expect(tooltip(page)).toHaveCount(0);
		await page.mouse.move(2, 2, { steps: 4 });
		await chip.hover();
		await expect(tooltip(page)).toBeVisible();
	});

	test("an Escape pressed in the frame in which a hover peek first appears closes it", async ({
		page,
	}) => {
		await page.clock.install();
		await openGallery(page);
		const chip = section(page, DARK, "Reference chips").getByRole("button", {
			name: "RNA-007:35–52",
		});
		// The page presses Escape itself, in the first task that sees the card in the document: the card is placed and shown
		// by then (that is in the commit), and the effects that run after the frame have not run. A peek that listens for
		// Escape only from such an effect has not heard it.
		await page.evaluate(() => {
			const seen = window as unknown as { escapedAtFirstSight?: boolean };
			const watch = new MutationObserver(() => {
				const card = document.querySelector('[role="tooltip"]');
				if (!card) return;
				watch.disconnect();
				seen.escapedAtFirstSight = true;
				window.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}),
				);
			});
			watch.observe(document.body, { childList: true, subtree: true });
		});
		await chip.hover();
		await page.waitForFunction(
			() =>
				(window as unknown as { escapedAtFirstSight?: boolean })
					.escapedAtFirstSight === true,
		);
		await expect(tooltip(page)).toHaveCount(0);
		// And it stays closed: Escape held it back, the pointer has not left.
		await page.clock.fastForward(600);
		await expect(tooltip(page)).toHaveCount(0);
	});

	test("focus handed back by a menu does not open the peek, and opening the menu closes it", async ({
		page,
	}) => {
		await openGallery(page);
		const peeks = section(page, DARK, "Peek card");
		const button = peeks.getByRole("button", {
			name: "Resource with a peek and a menu",
		});
		await button.focus();
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await expect(tooltip(page)).toBeVisible();

		await page.keyboard.press("Enter");
		const menu = page.getByRole("menu", { name: "Resource actions" });
		await expect(menu).toBeVisible();
		await expect(tooltip(page)).toHaveCount(0);

		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: "Resource with a peek and a menu",
			});
		await page.waitForTimeout(600);
		await expect(tooltip(page)).toHaveCount(0);

		// Choosing an item hands focus back as well.
		await page.keyboard.press("Enter");
		await expect(menu).toBeVisible();
		await page.keyboard.press("Enter");
		await expect(said(page, "Peek card")).toHaveText(
			"Last action: opened the resource",
		);
		await page.waitForTimeout(600);
		await expect(tooltip(page)).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: "Resource with a peek and a menu",
			});
	});

	test("removing a chip moves focus to the next chip, else the previous one, else the add button", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const tray = chips.locator("section").filter({
			has: page.getByRole("heading", { name: "Attached to this message" }),
		});
		const remove = (label: string) =>
			tray.getByRole("button", { name: `Remove ${label} from the message` });

		// The middle one: the next takes focus.
		await remove("Figure-2").focus();
		await page.keyboard.press("Enter");
		await expect(tray.getByRole("listitem")).toHaveCount(2);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				tag: "button",
				text: expect.stringContaining("rfam-pilot.csv"),
			});
		expect((await ring(page.locator(":focus"))).style).toBe("solid");

		// The last one: the previous takes focus.
		await remove("rfam-pilot.csv").focus();
		await page.keyboard.press("Enter");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				tag: "button",
				text: expect.stringContaining("RNA-001:35–52"),
			});

		// The only one: the tray's add button, never the page.
		await remove("RNA-001:35–52").focus();
		await page.keyboard.press("Enter");
		await expect(
			tray.getByText("Nothing is attached to this message."),
		).toBeVisible();
		await expect
			.poll(() => focused(page))
			.toMatchObject({ tag: "button", text: "Add references" });
		expect((await ring(page.locator(":focus"))).style).toBe("solid");
	});

	test("when the host removes the focused chip, focus goes to the next chip, never to the page; focus elsewhere is left there", async ({
		page,
	}) => {
		await openGallery(page);
		const chips = section(page, DARK, "Reference chips");
		const tray = chips.locator("section").filter({
			has: page.getByRole("heading", { name: "Attached to this message" }),
		});
		const host = chips.getByRole("button", {
			name: "Remove Figure-2 from outside the tray",
		});
		const mainOf = (label: RegExp) =>
			tray.locator('[data-slot="ref-chip-main"]').filter({ hasText: label });

		// The host's removal, with nobody asking: the chip that has focus goes, as when an agent's mark is dismissed elsewhere.
		await mainOf(/^Figure-2/).focus();
		await host.evaluate((el) => (el as HTMLButtonElement).click());
		await expect(tray.getByRole("listitem")).toHaveCount(2);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				tag: "button",
				text: expect.stringContaining("rfam-pilot.csv"),
			});
		await expect(host).toHaveAttribute("aria-disabled", "true");

		// Focus the person had put somewhere else is not taken: the chip that last had focus goes, and focus stays where it is.
		await page.reload();
		await openGallery(page);
		await mainOf(/^Figure-2/).focus();
		await host.focus();
		await page.keyboard.press("Enter");
		await expect(tray.getByRole("listitem")).toHaveCount(2);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				tag: "button",
				text: expect.stringContaining("Remove Figure-2"),
			});

		// A chip that is removed while another has focus leaves focus on that other one.
		await page.reload();
		await openGallery(page);
		await mainOf(/^RNA-001/).focus();
		await host.evaluate((el) => (el as HTMLButtonElement).click());
		await expect(tray.getByRole("listitem")).toHaveCount(2);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				tag: "button",
				text: expect.stringContaining("RNA-001"),
			});
	});
});

test.describe("tab strip", () => {
	test("one tab stop; arrows, Home and End move focus and wrap; Enter selects", async ({
		page,
	}) => {
		await openGallery(page);
		const strip = section(page, DARK, "Tab strip").getByRole("tablist", {
			name: "Canvas tabs",
			exact: true,
		});
		await expect(strip.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
		await expect(strip.locator('[role="tab"][tabindex="-1"]')).toHaveCount(3);

		await strip.getByRole("tab", { name: /rfam-pilot/ }).focus();
		await page.keyboard.press("ArrowRight");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("RNA-001"),
			});
		// Moving focus does not select.
		await expect(
			strip.getByRole("tab", { name: /rfam-pilot/ }),
		).toHaveAttribute("aria-selected", "true");
		await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("ArrowLeft");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("Run 7"),
			});
		await page.keyboard.press("ArrowRight");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("rfam-pilot"),
			});
		await page.keyboard.press("End");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("Run 7"),
			});
		await page.keyboard.press("Home");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("rfam-pilot"),
			});

		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Enter");
		await expect(strip.getByRole("tab", { name: /RNA-001/ })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(strip.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
		// Tab leaves the strip for what follows it, not for the next tab.
		await page.keyboard.press("Tab");
		expect(
			await strip.evaluate((el) => el.contains(document.activeElement)),
		).toBe(false);
	});

	const strip = (page: Page) =>
		section(page, DARK, "Tab strip").getByRole("tablist", {
			name: "Canvas tabs",
			exact: true,
		});
	// The tabs behind an open dialog are hidden from assistive technology, so they are counted by structure.
	const tabCount = (page: Page) =>
		page.locator(
			`section[aria-label="${DARK}"] [role="tablist"][aria-label="Canvas tabs"] [role="tab"]`,
		);
	const emptyStrip = (page: Page) =>
		section(page, DARK, "Tab strip").locator('[data-slot="tab-strip"]').first();

	test("Delete closes the tab; focus goes to the next tab, else the previous, else the empty state's action", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		await tabs.getByRole("tab", { name: /^Figure-2/ }).focus();
		await page.keyboard.press("Delete");
		await expect(tabs.getByRole("tab")).toHaveCount(3);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("Run 7"),
			});
		expect((await ring(page.locator(":focus"))).style).toBe("solid");

		// The last tab: the one before it.
		await page.keyboard.press("Delete");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("RNA-001"),
			});

		// A tab with unsaved edits asks (below); with it saved away the strip runs out and focus goes to the empty state's action.
		await page.keyboard.press("Home");
		await page.keyboard.press("Delete");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: expect.stringContaining("RNA-001") });
		await page.keyboard.press("Delete");
		const dialog = page.getByRole("alertdialog", {
			name: "Close RNA-001 with unsaved changes?",
		});
		await expect(dialog).toBeVisible();
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Close without saving" });
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		// No tabs: no tab list, the empty state in its place, and focus on its action, never on the page.
		await expect(tabs).toHaveCount(0);
		await expect(emptyStrip(page).getByText("Nothing is open.")).toBeVisible();
		await expect
			.poll(() => focused(page))
			.toMatchObject({ tag: "button", text: "Open a dataset" });
		expect((await ring(page.locator(":focus"))).style).toBe("solid");
	});

	test("a held Delete closes one tab, and the empty strips are not tab lists", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		await tabs.getByRole("tab", { name: /^Figure-2/ }).focus();
		await page.keyboard.down("Delete");
		await page.keyboard.down("Delete");
		await page.keyboard.down("Delete");
		await page.keyboard.up("Delete");
		await expect(tabs.getByRole("tab")).toHaveCount(3);

		// With no tabs there is no tab list, in any state, and the empty state says the same words in both places.
		const all = section(page, DARK, "Tab strip");
		for (const label of ["Loading tabs", "No tabs", "Tabs that failed"])
			await expect(all.getByRole("tablist", { name: label })).toHaveCount(0);
		await expect(
			all.getByRole("group", { name: "Loading tabs" }),
		).toHaveAttribute("aria-busy", "true");
		await expect(
			all.locator('[data-slot="tab-strip-empty-message"]'),
		).toHaveText("Nothing is open.");
		await expect(
			all.locator('[data-slot="tab-strip-empty-message"]'),
		).toHaveAttribute("tabindex", "-1");
	});

	test("closing a tab with unsaved edits asks, by the button, Delete and the menu, and the tab stays until it is answered", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		const dialog = page.getByRole("alertdialog", {
			name: "Close RNA-001 with unsaved changes?",
		});

		// Delete: the question, with the safe choice focused; the tab is still there.
		await tabs.getByRole("tab", { name: /^RNA-001/ }).focus();
		await page.keyboard.press("Delete");
		await expect(dialog).toBeVisible();
		await expect(dialog).toContainText("This cannot be undone.");
		await expect(tabCount(page)).toHaveCount(4);
		await expect(said(page, "Tab strip")).toHaveText("Last action: none");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Keep editing" });
		// Keeping it changes nothing and puts focus back on the tab.
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await expect(tabCount(page)).toHaveCount(4);
		await expect(said(page, "Tab strip")).toHaveText(
			"Last action: kept RNA-001 open",
		);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ role: "tab", text: expect.stringContaining("RNA-001") });

		// The button, with the pointer: the dot gave way to the ×, and the × asks.
		await tabs.getByRole("tab", { name: /^RNA-001/ }).hover();
		await page
			.locator('[data-slot="tab-close"][aria-label="Close RNA-001"]')
			.first()
			.click();
		await expect(dialog).toBeVisible();
		await expect(tabCount(page)).toHaveCount(4);
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(tabCount(page)).toHaveCount(4);

		// The tab's menu: Close asks too, and "Close without saving" closes it; focus goes to the tab that took its place.
		await tabs.getByRole("tab", { name: /^RNA-001/ }).focus();
		await page.keyboard.press("ContextMenu");
		await expect(
			page.getByRole("menu", { name: "RNA-001, tab menu" }),
		).toBeVisible();
		await page.keyboard.press("Enter");
		await expect(dialog).toBeVisible();
		await expect(tabCount(page)).toHaveCount(4);
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await expect(tabs.getByRole("tab")).toHaveCount(3);
		await expect(said(page, "Tab strip")).toHaveText(
			"Last action: closed without saving RNA-001",
		);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("Figure-2"),
			});
	});

	test("Close other tabs is a close like any other: with unsaved edits among them it asks once for the lot, and nothing closes until it is answered", async ({
		page,
	}) => {
		await openGallery(page);
		const narrow = section(page, DARK, "Tab strip")
			.locator('[data-slot="tab-strip"]')
			.filter({
				has: page.getByRole("tablist", { name: "Narrow canvas tabs" }),
			});
		// Read by structure: the page behind an open dialog is hidden from assistive technology.
		const narrowSaid = page
			.locator(
				`section[aria-label="${DARK}"] section[aria-label="Tab strip"] [role="status"][aria-label="Last action"]`,
			)
			.nth(1);
		const all = page.locator(
			`section[aria-label="${DARK}"] [role="tablist"][aria-label="Narrow canvas tabs"] [role="tab"]`,
		);
		const dialog = page.getByRole("alertdialog", { name: "Close 9 tabs?" });
		const open = async () => {
			await narrow.getByRole("tab", { name: /^notes\.md/ }).focus();
			await page.keyboard.press("ContextMenu");
			await expect(
				page.getByRole("menu", { name: "notes.md, tab menu" }),
			).toBeVisible();
			await step(page, "ArrowDown", "Close other tabs");
			await page.keyboard.press("Enter");
			await expect(dialog).toBeVisible();
		};
		await open();
		// It lists the unsaved tabs (two of the nine), and the safe choice has focus; nothing has closed.
		const subject = dialog.locator('[data-slot="confirm-subject"]');
		await expect(subject).toContainText("RNA-001");
		await expect(subject).toContainText("RNA-003");
		await expect(subject).not.toContainText("Figure-2");
		await expect(dialog).toContainText(
			"2 of them have edits you have not saved",
		);
		await expect(dialog.getByRole("button")).toHaveText([
			"Keep editing",
			"Save all and close",
			"Close without saving",
		]);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Keep editing" });
		await expect(all).toHaveCount(10);
		await expect(narrowSaid).toHaveText("Last action: none");
		// Keeping changes nothing.
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await expect(all).toHaveCount(10);
		await expect(narrowSaid).toHaveText("Last action: kept 9 tabs open");

		// Save all and close: the nine close, the one that was asked from stays.
		await open();
		await dialog.getByRole("button", { name: "Save all and close" }).click();
		await expect(dialog).toHaveCount(0);
		await expect(all).toHaveCount(1);
		await expect(narrowSaid).toHaveText("Last action: saved and closed 9 tabs");
	});

	test("Close other tabs with only one unsaved tab among them lists that one and offers Save and close", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		await tabs.getByRole("tab", { name: /^rfam-pilot/ }).focus();
		await page.keyboard.press("ContextMenu");
		await step(page, "ArrowDown", "Close other tabs");
		await page.keyboard.press("Enter");
		const dialog = page.getByRole("alertdialog", { name: "Close 3 tabs?" });
		await expect(dialog).toBeVisible();
		await expect(dialog.locator('[data-slot="confirm-subject"]')).toContainText(
			"RNA-001",
		);
		await expect(dialog).toContainText(
			"RNA-001 has edits you have not saved. Closing without saving loses them.",
		);
		await expect(dialog.getByRole("button")).toHaveText([
			"Keep editing",
			"Save and close",
			"Close without saving",
		]);
		await expect(tabCount(page)).toHaveCount(4);
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await expect(tabs.getByRole("tab")).toHaveCount(1);
		await expect(said(page, "Tab strip")).toHaveText(
			"Last action: closed without saving 3 tabs",
		);
	});

	test("the list of all tabs shows each tab as the strip does: unsaved dot, unseen mark, badge, and the tab's own name", async ({
		page,
	}) => {
		await openGallery(page);
		const narrow = section(page, DARK, "Tab strip")
			.locator('[data-slot="tab-strip"]')
			.filter({
				has: page.getByRole("tablist", { name: "Narrow canvas tabs" }),
			});
		await narrow.getByRole("button", { name: /^All 10 tabs/ }).focus();
		await page.keyboard.press("Enter");
		const menu = page.getByRole("menu", { name: "All tabs" });
		await expect(menu).toBeVisible();
		const entry = (name: string) =>
			menu.getByRole("menuitemradio", { name, exact: true });
		// The tab's own name, the same as in the strip.
		await expect(entry("RNA-001, unsaved changes")).toBeVisible();
		await expect(entry("RNA-003, unsaved changes")).toBeVisible();
		await expect(
			entry("Figure-2, opened by Agent 1, not yet viewed"),
		).toBeVisible();
		await expect(
			entry("notes.md, changed outside Studio, not yet viewed"),
		).toBeVisible();
		await expect(entry("Run 7, Agent 1 points here")).toBeVisible();
		// What it draws: the dot of an unsaved tab, the mark before the name, the badge after it; all pictures, none read.
		const read = async (name: string) =>
			entry(name).evaluate((el) => {
				const at = (s: string) => el.querySelector(s);
				const label = [...el.querySelectorAll("span")].find((s) =>
					s.classList.contains("truncate"),
				) as HTMLElement;
				const mark = at('[data-slot="unseen-mark"]') as HTMLElement | null;
				return {
					dot: Boolean(at('[data-slot="unsaved-dot"]')),
					markHidden: mark?.getAttribute("aria-hidden"),
					markBeforeName: mark
						? mark.getBoundingClientRect().right <=
							label.getBoundingClientRect().left
						: null,
					badge: at('[data-slot="highlight-badge"]')?.textContent ?? null,
				};
			});
		expect(await read("RNA-001, unsaved changes")).toMatchObject({ dot: true });
		expect(
			await read("Figure-2, opened by Agent 1, not yet viewed"),
		).toMatchObject({ dot: false, markHidden: "true", markBeforeName: true });
		expect(await read("Run 7, Agent 1 points here")).toMatchObject({
			badge: "Agent 1 points here",
		});
		await page.keyboard.press("Escape");
	});

	test("Save and close is the third action: it closes the tab and says it saved", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		await tabs.getByRole("tab", { name: /^RNA-001/ }).focus();
		await page.keyboard.press("Delete");
		await page.keyboard.press("Tab");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Save and close" });
		await page.keyboard.press("Enter");
		await expect(tabs.getByRole("tab")).toHaveCount(3);
		await expect(said(page, "Tab strip")).toHaveText(
			"Last action: saved and closed RNA-001",
		);
	});

	test("Save and close hands focus to the tab that took the closed tab's place, as a close does", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		// The tabs are rfam-pilot.csv, RNA-001, Figure-2, Run 7: closing the second leaves Figure-2 in its place.
		await tabs.getByRole("tab", { name: /^RNA-001/ }).focus();
		await page.keyboard.press("Delete");
		await page.keyboard.press("Tab");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Save and close" });
		await page.keyboard.press("Enter");
		await expect(said(page, "Tab strip")).toHaveText(
			"Last action: saved and closed RNA-001",
		);
		await expect(tabs.getByRole("tab")).toHaveCount(3);
		// Not on the page, not on the chip that opened the question, and not on the tab that was asked about, which is gone.
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("Figure-2"),
			});
		await expect(tabs.getByRole("tab", { name: /^Figure-2/ })).toBeFocused();
	});

	test("a tab says it is unsaved in its own name and advertises Delete; the close button is a picture for the pointer", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		// The name is the visible words first, then each fact once.
		const unsaved = tabs.getByRole("tab", { name: "RNA-001, unsaved changes" });
		await expect(unsaved).toHaveCount(1);
		await expect(unsaved).toHaveAttribute("aria-keyshortcuts", "Delete");
		await expect(
			tabs.getByRole("tab", {
				name: "Figure-2, opened by Agent 1, not yet viewed",
			}),
		).toHaveCount(1);
		await expect(
			tabs.getByRole("tab", { name: "Run 7, Agent 1 points here" }),
		).toHaveCount(1);
		// A tab list holds tabs: the close buttons and the dot are not exposed in it.
		await expect(tabs.getByRole("button")).toHaveCount(0);
		await expect(tabs.getByRole("img")).toHaveCount(0);

		const close = page
			.locator('[data-slot="tab-close"][aria-label="Close RNA-001"]')
			.first();
		await expect(close).toHaveAttribute("tabindex", "-1");
		await expect(close).toHaveAttribute("aria-hidden", "true");
		const box = await close.boundingBox();
		expect(box?.width).toBe(24);
		expect(box?.height).toBe(24);
		// Unsaved edits show a filled dot, with a tooltip, that gives way to the × when the tab is pointed at.
		const dot = page.locator('[data-slot="unsaved-dot"]').first();
		await expect(dot).toHaveAttribute("title", "Unsaved changes");
		await expect(dot).toHaveAttribute("aria-hidden", "true");
		await expect(close).toHaveAttribute("title", "Unsaved changes");
		await expect(dot).toBeVisible();
		await tabs.getByRole("tab", { name: /^RNA-001/ }).hover();
		await expect(dot).toBeHidden();
	});

	test("a menu opened with the Menu key or Shift+F10 opens at the focused tab, not in a corner of the window", async ({
		page,
	}) => {
		await openGallery(page);
		const figure = section(page, DARK, "Tab strip")
			.getByRole("tablist", { name: "Canvas tabs", exact: true })
			.getByRole("tab", { name: /Figure-2/ });
		// With room below it, so that the menu does not have to move up over it.
		await figure.evaluate((el) => el.scrollIntoView({ block: "start" }));
		await figure.focus();
		const tab = await figure.boundingBox();
		if (!tab) throw new Error("the tab has no box");
		for (const key of ["ContextMenu", "Shift+F10"]) {
			await page.keyboard.press(key);
			const menu = page.getByRole("menu", { name: "Figure-2, tab menu" });
			await expect(menu).toBeVisible();
			await page.waitForTimeout(250);
			const box = await menu.boundingBox();
			if (!box) throw new Error("the menu has no box");
			// Its leading edge by the tab's, and its top at the tab's bottom edge (the tab is 28 px).
			expect(Math.abs(box.x - tab.x), `${key}: left`).toBeLessThanOrEqual(16);
			expect(
				Math.abs(box.y - (tab.y + tab.height)),
				`${key}: top`,
			).toBeLessThanOrEqual(8);
			await page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);
			// Focus comes back a moment after the menu has gone, and the next key is for the tab.
			await expect(figure).toBeFocused();
		}
	});

	test("the Menu key and Shift+F10 open the tab's menu; it says who opened the tab and holds Close and the moves", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = section(page, DARK, "Tab strip");
		const strip = tabs.getByRole("tablist", {
			name: "Canvas tabs",
			exact: true,
		});
		const figure = strip.getByRole("tab", { name: /Figure-2/ });
		const menu = page.getByRole("menu", { name: "Figure-2, tab menu" });

		await figure.focus();
		await page.keyboard.press("ContextMenu");
		await expect(menu).toBeVisible();
		await expect(menu.getByText("Figure-2 · opened by Agent 1")).toBeVisible();
		for (const item of [
			"Close",
			"Close other tabs",
			"Split to the right",
			"Move to a new group",
		])
			await expect(
				menu.getByRole("menuitem", { name: item, exact: true }),
			).toBeVisible();
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "menuitem",
				text: expect.stringContaining("Close"),
			});
		// The shortcut is shown for the platform and announced as the item's key shortcut.
		await expect(
			menu.getByRole("menuitem", { name: "Close", exact: true }),
		).toHaveAttribute("aria-keyshortcuts", /W$/);

		// Arrow keys wrap.
		await step(page, "ArrowUp", "Move to a new group");
		await step(page, "ArrowDown", "Close");

		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("Figure-2"),
			});

		await page.keyboard.press("Shift+F10");
		await expect(menu).toBeVisible();
		await step(page, "ArrowDown", "Close other tabs");
		await step(page, "ArrowDown", "Split to the right");
		await page.keyboard.press("Enter");
		await expect(said(page, "Tab strip")).toHaveText(
			"Last action: split Figure-2 to the right",
		);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("Figure-2"),
			});
	});

	test("Close in the tab's menu closes it and focus goes to the next tab; Close other tabs says why it cannot when it cannot", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		await tabs.getByRole("tab", { name: /^rfam-pilot/ }).focus();
		await page.keyboard.press("ContextMenu");
		await expect(
			page.getByRole("menu", { name: "rfam-pilot.csv, tab menu" }),
		).toBeVisible();
		await page.keyboard.press("Enter");
		await expect(tabs.getByRole("tab")).toHaveCount(3);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("RNA-001"),
			});

		// Close other tabs: one tab is left and has focus.
		await expect(page.getByRole("menu")).toHaveCount(0);
		await page.keyboard.press("ContextMenu");
		await expect(
			page.getByRole("menu", { name: "RNA-001, tab menu" }),
		).toBeVisible();
		await step(page, "ArrowDown", "Close other tabs");
		await page.keyboard.press("Enter");
		await expect(tabs.getByRole("tab")).toHaveCount(1);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("RNA-001"),
			});

		// Now it cannot: the item stays, can be reached, and says why in its place.
		await expect(page.getByRole("menu")).toHaveCount(0);
		await page.keyboard.press("ContextMenu");
		const menu = page.getByRole("menu", { name: "RNA-001, tab menu" });
		await expect(menu).toBeVisible();
		await step(page, "ArrowDown", "Close other tabs");
		const others = menu.getByRole("menuitem", { name: /Close other tabs/ });
		await expect(others).toHaveAttribute("aria-disabled", "true");
		await expect(others).toContainText("No other tabs");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("Close other tabs"),
			});
		// Choosing it does nothing: the menu stays open and takes the next key, and the host was asked nothing. A menu that is
		// closing is still on the screen for a moment, so that is not what shows it: the next key, and the host's line, do.
		const asked = (await said(page, "Tab strip").textContent()) ?? "";
		await page.keyboard.press("Enter");
		await step(page, "ArrowDown", "Split to the right");
		await expect(said(page, "Tab strip")).toHaveText(asked);
		await expect(said(page, "Tab strip")).not.toContainText("asked to close");
		// The tabs are hidden from assistive technology while the menu is open, so they are counted by structure.
		await expect(
			page.locator(
				`section[aria-label="${DARK}"] [role="tablist"][aria-label="Canvas tabs"] [role="tab"]`,
			),
		).toHaveCount(1);
	});

	test('the tab menu says "you" in the middle of a line, and "Agent 1" as it is', async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		// A person who opened a tab is "you" after "opened by", not "You": the label is written for the start of a line.
		await tabs
			.getByRole("tab", { name: /^rfam-pilot/ })
			.click({ button: "right" });
		const own = page.getByRole("menu", { name: "rfam-pilot.csv, tab menu" });
		await expect(own.getByText("rfam-pilot.csv · opened by you")).toBeVisible();
		await expect(own.getByText(/opened by You/)).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(own).toHaveCount(0);
		await tabs
			.getByRole("tab", { name: /^Figure-2/ })
			.click({ button: "right" });
		await expect(
			page
				.getByRole("menu", { name: "Figure-2, tab menu" })
				.getByText("Figure-2 · opened by Agent 1"),
		).toBeVisible();
	});

	test("the list of all tabs stays while it is open, even when the tabs come to fit; focus never falls to the page", async ({
		page,
	}) => {
		await openGallery(page);
		const narrow = page
			.locator(
				`section[aria-label="${DARK}"] section[aria-label="Tab strip"] [data-slot="tab-strip"]`,
			)
			.filter({
				has: page.locator('[role="tablist"][aria-label="Narrow canvas tabs"]'),
			});
		// Raw selectors: an open menu hides the page from role locators.
		const button = narrow.locator('[data-slot="tab-list-button"]');
		await button.click();
		const menu = page.getByRole("menu", { name: "All tabs" });
		await expect(menu).toBeVisible();
		await page.keyboard.press("ArrowDown");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ role: "menuitemradio" });

		// The strip is widened (the window grew, or an agent closed tabs) until its tabs fit.
		await narrow.evaluate((el) => {
			(el.parentElement as HTMLElement).style.width = "2400px";
		});
		await page.waitForTimeout(400);
		await expect(menu).toBeVisible();
		await expect(button).toHaveCount(1);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ role: "menuitemradio" });

		// Escape closes it; the button has nothing left to list, so it goes, and focus goes to the selected tab, not to the page.
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect(button).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "tab",
				text: expect.stringContaining("rfam-pilot.csv"),
			});

		// A tab chosen from the list takes focus as before, with the strip too narrow or wide enough.
		await page.reload();
		await openGallery(page);
		await expect(button).toHaveCount(1);
		await button.click();
		await page.getByRole("menuitemradio", { name: /^Job 14/ }).click();
		await expect
			.poll(() => focused(page))
			.toMatchObject({ role: "tab", text: expect.stringContaining("Job 14") });
	});

	test("a press on a tab's close button does not give it focus, and a cancelled confirmation does not return focus to it", async ({
		page,
	}) => {
		await openGallery(page);
		const tabs = strip(page);
		const unsaved = tabs.getByRole("tab", { name: /^RNA-001/ });
		await unsaved.hover();
		const close = page
			.locator('[data-slot="tab-close"][aria-label="Close RNA-001"]')
			.first();
		const box = await close.boundingBox();
		if (!box) throw new Error("the close button has no box");
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		// Pressed, and not focused: a hidden button that took focus is a place nobody can reach or hear.
		expect(
			await page.evaluate(
				() => document.activeElement?.getAttribute("data-slot") ?? null,
			),
		).not.toBe("tab-close");
		await page.mouse.up();
		const dialog = page.getByRole("alertdialog");
		await expect(dialog).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect
			.poll(() =>
				page.evaluate(() => {
					const el = document.activeElement;
					return {
						onPage: el !== null && el !== document.body,
						hidden: el?.closest('[aria-hidden="true"]') !== null,
					};
				}),
			)
			.toEqual({ onPage: true, hidden: false });
	});

	test("too many tabs scroll, and a menu lists them all; choosing one brings it into view", async ({
		page,
	}) => {
		await openGallery(page);
		const narrow = section(page, DARK, "Tab strip")
			.locator('[data-slot="tab-strip"]')
			.filter({
				has: page.getByRole("tablist", { name: "Narrow canvas tabs" }),
			});
		const strip = narrow.getByRole("tablist", { name: "Narrow canvas tabs" });
		const button = narrow.getByRole("button", { name: /^All \d+ tabs/ });
		await expect(button).toBeVisible();
		// The button shows how many tabs there are and its chevron, and nothing else: "✦ 10" was read as "10 agent items" and "ten
		// agent notifications", and before that the sparkle in the chevron's place as an AI menu. The name is a true count, the
		// visible words first: three of the ten are unseen, and it says three.
		await expect(button).toHaveAccessibleName("All 10 tabs, 3 not yet viewed");
		await expect(button.locator('[data-slot="tab-count"]')).toHaveText("10");
		await expect(button.locator("svg.lucide-chevron-down")).toHaveCount(1);
		await expect(button.locator('[data-slot="unseen-mark"]')).toHaveCount(0);
		await expect(button.locator("svg")).toHaveCount(1);
		await expect(button.getByRole("img")).toHaveCount(0);
		const order = await button.evaluate((el) => {
			const at = (s: string) =>
				el.querySelector(s)?.getBoundingClientRect().left ?? Number.NaN;
			return {
				count: at('[data-slot="tab-count"]'),
				chevron: at("svg.lucide-chevron-down"),
			};
		});
		expect(order.count).toBeLessThan(order.chevron);
		// From the selected tab, Tab goes to the button.
		await strip.getByRole("tab", { name: /rfam-pilot/ }).focus();
		await page.keyboard.press("Tab");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: expect.stringContaining("All 10 tabs") });
		await expect(button).toHaveAttribute("aria-haspopup", "menu");

		await page.keyboard.press("Enter");
		const menu = page.getByRole("menu", { name: "All tabs" });
		await expect(menu).toBeVisible();
		// One choice among several: radio items, the open tab checked and focused when the menu opens.
		await expect(menu.getByRole("menuitemradio")).toHaveCount(10);
		await expect(menu.getByRole("menuitemcheckbox")).toHaveCount(0);
		await expect(
			menu.getByRole("menuitemradio", { name: /rfam-pilot/ }),
		).toHaveAttribute("aria-checked", "true");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "menuitemradio",
				text: expect.stringContaining("rfam-pilot"),
			});
		await page.keyboard.press("End");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: expect.stringContaining("Job 14") });
		await page.keyboard.press("Enter");
		const job = strip.getByRole("tab", { name: /Job 14/ });
		await expect(job).toHaveAttribute("aria-selected", "true");
		// After a choice focus is on the chosen tab, not back on the list's button.
		await expect(menu).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ role: "tab", text: expect.stringContaining("Job 14") });
		// Opening it again puts focus on the tab that is open now, which is the one chosen.
		await button.focus();
		await page.keyboard.press("Enter");
		await expect(
			page
				.getByRole("menu", { name: "All tabs" })
				.getByRole("menuitemradio", { name: /Job 14/ }),
		).toHaveAttribute("aria-checked", "true");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: expect.stringContaining("Job 14") });
		await page.keyboard.press("Escape");
		// Escape chooses nothing: focus goes back to the button.
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: expect.stringContaining("All 10 tabs") });
		// A focused tab is wholly in view, its close button too, with room for its ring, at both ends of the strip.
		const room = async (name: RegExp) => {
			await strip.getByRole("tab", { name }).focus();
			const whole = narrow.locator("[data-tab-id]").filter({
				has: page.getByRole("tab", { name }),
			});
			return expect
				.poll(async () => {
					const [tab, list] = await Promise.all([
						whole.boundingBox(),
						strip.boundingBox(),
					]);
					if (!tab || !list) return false;
					// The ring is 2 px wide and 2 px off: 4 px of the strip's edge are the ring's, and the list button is outside the list.
					return (
						tab.x >= list.x + 4 - 1 &&
						tab.x + tab.width <= list.x + list.width - 4 + 1
					);
				})
				.toBe(true);
		};
		await room(/Job 14/);
		await room(/rfam-pilot/);
		await room(/RNA-003/);
	});
});

test.describe("menus", () => {
	test("a dropdown opens from the keyboard, moves and wraps, finds by typing, and gives focus back", async ({
		page,
	}) => {
		await openGallery(page);
		const menus = section(page, DARK, "Menu");
		const trigger = menus.getByRole("button", { name: "Dataset actions" });
		const menu = page.getByRole("menu", { name: "Dataset actions" });
		await trigger.focus();
		await page.keyboard.press("Enter");
		await expect(menu).toBeVisible();
		// While a menu is open the page behind it is hidden from assistive technology, the trigger included.
		await expect(
			page.locator('button[aria-haspopup="menu"][aria-expanded="true"]'),
		).toHaveText("Dataset actions");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "menuitem",
				text: expect.stringContaining("Open"),
			});
		await expect(menu.getByText("Dataset", { exact: true })).toBeVisible();

		const order = [
			"Rename…",
			"Wrap long lines",
			"Show gridlines",
			"Export…",
			"Remove…",
			"Open",
		];
		for (const name of order) {
			await page.keyboard.press("ArrowDown");
			await expect
				.poll(() => focused(page), { message: name })
				.toMatchObject({
					text: expect.stringContaining(name),
				});
		}
		await page.keyboard.press("End");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("Remove…"),
			});
		await page.keyboard.press("Home");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("Open"),
			});
		await page.keyboard.press("r");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("Rename…"),
			});

		// A shortcut is shown as the platform writes it and announced as the item's key shortcut.
		await expect(menu.getByRole("menuitem", { name: "Open" })).toHaveAttribute(
			"aria-keyshortcuts",
			"Enter",
		);
		await expect(
			menu.getByRole("menuitem", { name: /Remove/ }),
		).toHaveAttribute("aria-keyshortcuts", /^(Control|Meta)\+Backspace$/);
		await expect(
			menu.getByText(/^(⌘Backspace|Ctrl\+Backspace)$/),
		).toBeVisible();

		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Dataset actions" });
	});

	test("an item that is unavailable says why in its place, can be reached, and does nothing", async ({
		page,
	}) => {
		await openGallery(page);
		const menus = section(page, DARK, "Menu");
		await menus.getByRole("button", { name: "Dataset actions" }).focus();
		await page.keyboard.press("Enter");
		const menu = page.getByRole("menu", { name: "Dataset actions" });
		await expect(menu).toBeVisible();
		await expect.poll(() => focused(page)).toMatchObject({ role: "menuitem" });
		await step(page, "End", "Remove…");
		await step(page, "ArrowUp", "Export…");
		const item = menu.getByRole("menuitem", { name: /Export…/ });
		await expect(item).toHaveAttribute("aria-disabled", "true");
		await expect(item).toContainText("Nothing selected");
		await page.keyboard.press("Enter");
		await expect(menu).toBeVisible();
		await expect(said(page, "Menu")).toHaveText("Last action: none");
	});

	test("a check item has aria-checked and a check glyph when it is on and nothing when it is off, and choosing an item reaches the host", async ({
		page,
	}) => {
		await openGallery(page);
		const menus = section(page, DARK, "Menu");
		const trigger = menus.getByRole("button", { name: "Dataset actions" });
		await trigger.focus();
		await page.keyboard.press("Enter");
		const wrap = page.getByRole("menuitemcheckbox", {
			name: "Wrap long lines",
		});
		await expect(wrap).toHaveAttribute("aria-checked", "true");
		await expect.poll(() => focused(page)).toMatchObject({ role: "menuitem" });
		// On: a check glyph. Off: nothing in its place. Never a bar on the item's edge.
		const glyphs = (name: string) =>
			page.getByRole("menuitemcheckbox", { name }).evaluate((el) => ({
				svgs: el.querySelectorAll("svg").length,
				bar: getComputedStyle(el, "::before").content,
			}));
		expect(await glyphs("Wrap long lines")).toEqual({ svgs: 1, bar: "none" });
		expect(await glyphs("Show gridlines")).toEqual({ svgs: 0, bar: "none" });
		await expect(
			page.getByRole("menuitemcheckbox", { name: "Show gridlines" }),
		).toHaveAttribute("aria-checked", "false");
		await step(page, "ArrowDown", "Rename…");
		await step(page, "ArrowDown", "Wrap long lines");
		await page.keyboard.press("Space");
		// Reopen: the choice was kept.
		await expect(page.getByRole("menu")).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Dataset actions" });
		await page.keyboard.press("Enter");
		await expect(
			page.getByRole("menuitemcheckbox", { name: "Wrap long lines" }),
		).toHaveAttribute("aria-checked", "false");
		await expect.poll(() => focused(page)).toMatchObject({ role: "menuitem" });
		await page.keyboard.press("Enter");
		await expect(said(page, "Menu")).toHaveText("Last action: Open");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Dataset actions" });
	});

	test("every menu fits the room it has: at 720 × 450 and shorter it stays 8 px inside the window, scrolls inside, and shows the focused item", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 720, height: 450 });
		await openGallery(page);
		const inside = async (menu: Locator, what: string) => {
			const [box, view] = await Promise.all([
				menu.boundingBox(),
				page.evaluate(() => ({
					width: window.innerWidth,
					height: window.innerHeight,
				})),
			]);
			if (!box) throw new Error(`${what} has no box`);
			expect(box.y, `${what}: top`).toBeGreaterThanOrEqual(7);
			expect(box.x, `${what}: left`).toBeGreaterThanOrEqual(7);
			expect(box.y + box.height, `${what}: bottom`).toBeLessThanOrEqual(
				view.height - 7,
			);
			expect(box.x + box.width, `${what}: right`).toBeLessThanOrEqual(
				view.width - 7,
			);
		};
		const focusedItemShown = async (menu: Locator, what: string) => {
			const result = await menu.evaluate((el) => {
				const item = document.activeElement as HTMLElement | null;
				if (!item || !el.contains(item)) return null;
				const room = el.getBoundingClientRect();
				const at = item.getBoundingClientRect();
				return {
					inMenu: at.top >= room.top - 1 && at.bottom <= room.bottom + 1,
					inWindow: at.top >= 0 && at.bottom <= window.innerHeight,
				};
			});
			expect(result, `${what}: focus is in the menu`).not.toBeNull();
			expect(result?.inMenu, `${what}: the item is in the menu's box`).toBe(
				true,
			);
			expect(result?.inWindow, `${what}: the item is on the screen`).toBe(true);
		};

		// The list of all tabs, which grows with the tabs: the case the reader found.
		const narrow = section(page, DARK, "Tab strip")
			.locator('[data-slot="tab-strip"]')
			.filter({
				has: page.getByRole("tablist", { name: "Narrow canvas tabs" }),
			});
		const list = narrow.getByRole("button", { name: /^All \d+ tabs/ });
		await list.focus();
		await page.keyboard.press("Enter");
		const all = page.getByRole("menu", { name: "All tabs" });
		await expect(all).toBeVisible();
		await page.waitForTimeout(300);
		await inside(all, "list of all tabs");
		await focusedItemShown(all, "list of all tabs");
		await page.keyboard.press("End");
		await focusedItemShown(all, "list of all tabs, at the end");
		await page.keyboard.press("Home");
		await focusedItemShown(all, "list of all tabs, at the start");
		await page.keyboard.press("Escape");

		// The dropdown, whose "Dataset" label was cut by 27 px.
		const actions = section(page, DARK, "Menu").getByRole("button", {
			name: "Dataset actions",
		});
		await actions.focus();
		await page.keyboard.press("Enter");
		const dataset = page.getByRole("menu", { name: "Dataset actions" });
		await expect(dataset).toBeVisible();
		await page.waitForTimeout(300);
		await inside(dataset, "Dataset actions");
		await expect(dataset.getByText("Dataset", { exact: true })).toBeVisible();
		await page.keyboard.press("Escape");

		// A window so short that no menu fits whole: it scrolls inside its room, and every item can be reached.
		await page.setViewportSize({ width: 720, height: 240 });
		await actions.focus();
		await page.keyboard.press("Enter");
		await expect(dataset).toBeVisible();
		await page.waitForTimeout(300);
		await inside(dataset, "Dataset actions in a short window");
		expect(
			await dataset.evaluate((el) => el.scrollHeight > el.clientHeight),
		).toBe(true);
		await page.keyboard.press("End");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: expect.stringContaining("Remove…") });
		await focusedItemShown(dataset, "Dataset actions in a short window");
		await page.keyboard.press("Escape");

		// A context menu opened low in the window.
		await page.setViewportSize({ width: 720, height: 450 });
		const row = section(page, DARK, "Menu").getByRole("button", {
			name: "rfam-pilot.csv",
		});
		await row.scrollIntoViewIfNeeded();
		await row.click({ button: "right" });
		const rowMenu = page.getByRole("menu", { name: "Row actions" });
		await expect(rowMenu).toBeVisible();
		await page.waitForTimeout(300);
		await inside(rowMenu, "Row actions");
	});

	test("an entry that cannot be used shows the not-allowed cursor, and choosing it keeps the menu open", async ({
		page,
	}) => {
		await openGallery(page);
		await section(page, DARK, "Menu")
			.getByRole("button", { name: "Dataset actions" })
			.click();
		const menu = page.getByRole("menu", { name: "Dataset actions" });
		const item = menu.getByRole("menuitem", { name: /^Export…/ });
		await expect(item).toHaveAttribute("aria-disabled", "true");
		expect(await item.evaluate((el) => getComputedStyle(el).cursor)).toBe(
			"not-allowed",
		);
		await item.focus();
		await page.keyboard.press("Enter");
		await expect(menu).toBeVisible();
		await expect(said(page, "Menu")).toHaveText("Last action: none");
	});

	test("an entry that cannot be used does nothing when it is chosen, whatever kind it is: no action runs and no choice changes", async ({
		page,
	}) => {
		await openGallery(page);
		await section(page, DARK, "Menu")
			.getByRole("button", { name: "Sort and share" })
			.click();
		const menu = page.getByRole("menu", { name: "Sort and share" });
		await expect(menu).toBeVisible();
		const line = said(page, "Menu");
		await expect(line).toHaveText("Last action: none");
		const name = menu.getByRole("menuitemradio", { name: /^Sort by name/ });
		const size = menu.getByRole("menuitemradio", { name: /^Sort by size/ });
		const pin = menu.getByRole("menuitemcheckbox", { name: /^Pin to the top/ });
		const share = menu.getByRole("menuitem", { name: /^Share…/ });
		for (const entry of [size, pin, share])
			await expect(entry).toHaveAttribute("aria-disabled", "true");
		await expect(name).toHaveAttribute("aria-checked", "true");
		await expect(size).toHaveAttribute("aria-checked", "false");
		await expect(pin).toHaveAttribute("aria-checked", "false");

		// A closing menu is still on the screen for a moment, so that is not what shows that it stayed: the next key moves focus
		// in it (it would not, were it closing), and the host's line and the choices are as they were.
		const unchanged = async () => {
			await expect(line).toHaveText("Last action: none");
			await expect(name).toHaveAttribute("aria-checked", "true");
			await expect(size).toHaveAttribute("aria-checked", "false");
			await expect(pin).toHaveAttribute("aria-checked", "false");
		};
		// A radio entry, by Enter and then by Space.
		await size.focus();
		await page.keyboard.press("Enter");
		await step(page, "ArrowUp", "Sort by date");
		await unchanged();
		await size.focus();
		await page.keyboard.press("Space");
		await step(page, "ArrowDown", "Pin to the top");
		await unchanged();
		// A check entry.
		await page.keyboard.press("Enter");
		await step(page, "ArrowDown", "Share…");
		await unchanged();
		await pin.focus();
		await page.keyboard.press("Space");
		await step(page, "ArrowUp", "Sort by size");
		await unchanged();
		// An ordinary entry.
		await share.focus();
		await page.keyboard.press("Enter");
		await step(page, "ArrowUp", "Pin to the top");
		await unchanged();
		// By the pointer: the menu stays open, and nothing was done.
		// (Playwright waits for an entry that is `aria-disabled` to be enabled, and it never is: the press is forced.)
		await size.click({ force: true });
		await pin.click({ force: true });
		await share.click({ force: true });
		// Where the pointer left focus depends on where it moved last, so the key starts from an entry of the test's own choosing.
		await share.focus();
		await step(page, "ArrowUp", "Pin to the top");
		await unchanged();
		// An entry that can be used still works, and closes the menu.
		await menu.getByRole("menuitemradio", { name: /^Sort by date/ }).click();
		await expect(menu).toHaveCount(0);
		await expect(line).toHaveText("Last action: Sort by date");
	});

	test("a context menu in a window too short for it stays inside the window, scrolls, and every item can be reached", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 720, height: 240 });
		await openGallery(page);
		const row = section(page, DARK, "Menu").getByRole("button", {
			name: "rfam-pilot.csv",
		});
		// Low in the window, where there is the least room under it.
		await row.evaluate((el) => el.scrollIntoView({ block: "end" }));
		await row.click({ button: "right" });
		const menu = page.getByRole("menu", { name: "Row actions" });
		await expect(menu).toBeVisible();
		const inside = () =>
			menu.evaluate((el) => {
				const box = el.getBoundingClientRect();
				return (
					box.top >= 7 &&
					box.bottom <= window.innerHeight - 7 &&
					box.left >= 7 &&
					box.right <= window.innerWidth - 7
				);
			});
		await expect.poll(inside).toBe(true);
		// The room is smaller than the menu: it scrolls inside its box.
		expect(await menu.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(
			true,
		);
		await page.keyboard.press("End");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: expect.stringContaining("Remove…") });
		const reached = await menu.evaluate((el) => {
			const at = document.activeElement?.getBoundingClientRect();
			const room = el.getBoundingClientRect();
			return !!at && at.top >= room.top - 1 && at.bottom <= room.bottom + 1;
		});
		expect(reached).toBe(true);
		expect(await inside()).toBe(true);
	});

	test("loading, empty and error menus", async ({ page }) => {
		await openGallery(page);
		const menus = section(page, DARK, "Menu");

		await menus.getByRole("button", { name: "Loading menu" }).click();
		const loading = page.getByRole("menu", { name: "Loading menu" });
		// A menu has items: a menu that is loading is busy and has one, unavailable, that says so.
		await expect(loading).toHaveAttribute("aria-busy", "true");
		const wait = loading.getByRole("menuitem", { name: "Loading…" });
		await expect(wait).toHaveAttribute("aria-disabled", "true");
		await expect(loading.getByRole("menuitem")).toHaveCount(1);
		// The skeleton shows after 200 ms.
		await expect(loading.locator(".animate-pulse")).toHaveCount(2);
		await page.keyboard.press("Enter");
		await expect(loading).toBeVisible();
		await page.keyboard.press("Escape");

		await menus.getByRole("button", { name: "Empty menu" }).click();
		const empty = page.getByRole("menu", { name: "Empty menu" });
		await expect(empty.getByText("No sessions yet.")).toBeVisible();
		// An empty menu and one that failed are described by their message: it is read on entering.
		await expect(empty).toHaveAccessibleDescription("No sessions yet.");
		await empty.getByRole("menuitem", { name: "New session" }).click();
		await expect(said(page, "Menu")).toHaveText("Last action: New session");

		await menus.getByRole("button", { name: "Menu that failed" }).click();
		const failed = page.getByRole("menu", { name: "Menu that failed" });
		await expect(failed.getByRole("alert")).toHaveText(
			"The session list could not be read.",
		);
		await expect(failed).toHaveAccessibleDescription(
			"The session list could not be read.",
		);
		await failed.getByRole("menuitem", { name: "Retry" }).click();
		await expect(said(page, "Menu")).toHaveText("Last action: Retry");
	});

	test("a box that holds a menu and nothing else says so and opens it on Enter and Space; a tab, whose action is Enter, says it has a menu", async ({
		page,
	}) => {
		await openGallery(page);
		const box = section(page, DARK, "Menu").getByRole("button", {
			name: "rfam-pilot.csv",
		});
		const menu = page.getByRole("menu", { name: "Row actions" });
		await expect(box).toHaveAttribute("aria-haspopup", "menu");
		for (const key of ["Enter", " "]) {
			await box.focus();
			await page.keyboard.press(key);
			await expect(menu, `${JSON.stringify(key)} opens the menu`).toBeVisible();
			await expect
				.poll(() => focused(page))
				.toMatchObject({ role: "menuitem" });
			await page.keyboard.press("Escape");
			await expect(menu).toHaveCount(0);
			await expect
				.poll(() => focused(page))
				.toMatchObject({ text: "rfam-pilot.csv" });
		}
		// A modified Enter is not the box's.
		await box.focus();
		await page.keyboard.press("Shift+Enter");
		await expect(menu).toHaveCount(0);

		// A tab has a menu too, opened by the Menu key; Enter on it still selects it.
		const tab = section(page, DARK, "Tab strip")
			.getByRole("tablist", { name: "Canvas tabs", exact: true })
			.getByRole("tab", { name: /^Figure-2/ });
		await expect(tab).toHaveAttribute("aria-haspopup", "menu");
		await tab.focus();
		await page.keyboard.press("Enter");
		await expect(
			page.getByRole("menu", { name: "Figure-2, tab menu" }),
		).toHaveCount(0);
		await expect(tab).toHaveAttribute("aria-selected", "true");
	});

	test("a context menu opens from the secondary click, the Menu key and Shift+F10, and gives focus back", async ({
		page,
	}) => {
		await openGallery(page);
		const row = section(page, DARK, "Menu").getByRole("button", {
			name: "rfam-pilot.csv",
		});
		const menu = page.getByRole("menu", { name: "Row actions" });
		await row.click({ button: "right" });
		await expect(menu).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);

		await row.evaluate((el) => el.scrollIntoView({ block: "start" }));
		await row.focus();
		const at = await row.boundingBox();
		if (!at) throw new Error("the row has no box");
		await page.keyboard.press("ContextMenu");
		await expect(menu).toBeVisible();
		// Near the focused row's bottom-left corner, not the window's.
		await page.waitForTimeout(250);
		const shown = await menu.boundingBox();
		if (!shown) throw new Error("the menu has no box");
		expect(Math.abs(shown.x - at.x)).toBeLessThanOrEqual(16);
		expect(Math.abs(shown.y - (at.y + at.height))).toBeLessThanOrEqual(8);
		await expect.poll(() => focused(page)).toMatchObject({ role: "menuitem" });
		await page.keyboard.press("Escape");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "rfam-pilot.csv" });

		await page.keyboard.press("Shift+F10");
		await expect(menu).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
	});
});

test.describe("a menu and a dialog form one stack", () => {
	test("a menu item that opens the confirmation: focus is in the dialog, Escape closes only the dialog, and the page takes clicks afterwards", async ({
		page,
	}) => {
		await openGallery(page);
		const menus = section(page, DARK, "Menu");
		const trigger = menus.getByRole("button", { name: "Dataset actions" });
		await trigger.focus();
		await page.keyboard.press("Enter");
		const menu = page.getByRole("menu", { name: "Dataset actions" });
		await expect(menu).toBeVisible();
		await menu.getByRole("menuitem", { name: /^Remove…/ }).focus();
		await page.keyboard.press("Enter");
		const dialog = page.getByRole("alertdialog", {
			name: "Remove notes.md from this project?",
		});
		await expect(dialog).toBeVisible();
		// Where focus is 600 ms later: on the safe choice, with its ring, and inside the modal. With two copies of the layer and
		// focus internals it stayed on the menu's trigger, outside the modal.
		await page.waitForTimeout(600);
		await expect.poll(() => focused(page)).toMatchObject({ text: "Keep it" });
		expect(
			await page.evaluate(
				() => document.activeElement?.closest("[role=alertdialog]") !== null,
			),
		).toBe(true);
		expect((await ring(page.locator(":focus"))).style).toBe("solid");

		// One Escape closes the dialog and nothing else, and focus goes to what opened the menu.
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Dataset actions" });
		await expect(said(page, "Menu")).toHaveText("Last action: kept notes.md");

		// The page takes clicks: no `pointer-events: none` is left on the body, and a plain button outside answers.
		expect(await page.evaluate(() => document.body.style.pointerEvents)).toBe(
			"",
		);
		await menus.getByRole("button", { name: "Empty menu" }).click();
		await expect(page.getByRole("menu", { name: "Empty menu" })).toBeVisible();
		await page.keyboard.press("Escape");
		await menus.getByRole("button", { name: "Menu that failed" }).click();
		await expect(
			page.getByRole("menu", { name: "Menu that failed" }),
		).toBeVisible();
	});

	test("confirming from the menu item leaves no layer behind", async ({
		page,
	}) => {
		await openGallery(page);
		const menus = section(page, DARK, "Menu");
		await menus.getByRole("button", { name: "Dataset actions" }).focus();
		await page.keyboard.press("Enter");
		await page.getByRole("menuitem", { name: /^Remove…/ }).click();
		await expect(page.getByRole("alertdialog")).toBeVisible();
		await page.keyboard.press("Enter");
		// "Keep it" has focus: Enter keeps, and the layers are gone.
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		await expect(page.getByRole("menu")).toHaveCount(0);
		expect(await page.evaluate(() => document.body.style.pointerEvents)).toBe(
			"",
		);
	});
});

test.describe("confirm dialog", () => {
	test("the safe choice has focus and its ring; Tab stays inside; Escape is the safe choice and focus goes back", async ({
		page,
	}) => {
		await openGallery(page);
		const dialogs = section(page, DARK, "Confirm dialog");
		const opener = dialogs.getByRole("button", { name: "Stop a job…" });
		const dialog = page.getByRole("alertdialog", { name: "Stop job 14?" });
		await opener.focus();
		await page.keyboard.press("Enter");
		await expect(dialog).toBeVisible();
		await expect
			.poll(() => focused(page))
			.toMatchObject({ tag: "button", text: "Keep running" });
		expect((await ring(page.locator(":focus"))).style).toBe("solid");
		// What will happen, to what, and whether it can be undone.
		await expect(dialog).toHaveAccessibleDescription(
			/Job 14 · Train probe.*The job stops now.*cannot be resumed/s,
		);

		for (let n = 0; n < 6; n++) {
			await page.keyboard.press("Tab");
			expect(
				await page.evaluate(
					() => !!document.activeElement?.closest('[role="alertdialog"]'),
				),
			).toBe(true);
		}
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(said(page, "Confirm dialog")).toHaveText(
			"Last action: Job 14 keeps running",
		);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Stop a job…" });
	});

	test("the acting button of a dialog that is open is an ordinary button when what it does can be undone, has no fill when it cannot, and is never the filled accent", async ({
		page,
	}) => {
		await openGallery(page);
		const dialogs = section(page, DARK, "Confirm dialog");
		const ground = (button: Locator) =>
			button.evaluate((el) => {
				const dialog = el.closest('[role="alertdialog"]') as HTMLElement;
				return {
					background: getComputedStyle(el).backgroundColor,
					accent: getComputedStyle(dialog).getPropertyValue("--accent").trim(),
					fill: getComputedStyle(el).getPropertyValue("--fill").trim(),
				};
			});
		const rgb = (colour: string) => parseColour(colour).rgb.join();
		// Remove can be undone from History; Stop cannot be undone, and its button is a ring and words in the danger tone, unfilled.
		for (const [opener, title, acting, safe, filled] of [
			[
				"Remove an artifact…",
				"Remove notes.md from this project?",
				"Remove",
				"Keep it",
				true,
			],
			["Stop a job…", "Stop job 14?", "Stop job", "Keep running", false],
		] as const) {
			await dialogs.getByRole("button", { name: opener }).click();
			const dialog = page.getByRole("alertdialog", { name: title });
			await expect(dialog).toBeVisible();
			const act = await ground(
				dialog.getByRole("button", { name: acting, exact: true }),
			);
			const keep = await ground(
				dialog.getByRole("button", { name: safe, exact: true }),
			);
			expect(act.accent, title).not.toBe("");
			// Not the accent. The safe choice has the ordinary button's ground, and so has an action that can be undone.
			expect(rgb(act.background), `${title}: the acting button`).not.toBe(
				rgb(act.accent),
			);
			expect(rgb(keep.background), `${title}: the ordinary ground`).toBe(
				rgb(keep.fill),
			);
			if (filled)
				expect(rgb(act.background), `${title}: against the safe choice`).toBe(
					rgb(keep.background),
				);
			else
				expect(parseColour(act.background).alpha, `${title}: no fill`).toBe(0);
			await page.keyboard.press("Escape");
			await expect(dialog).toHaveCount(0);
		}
	});

	test("in a window of 320 by 256, the smallest there is, a dialog is as tall as its room: its text scrolls and its buttons stay in sight; where it fits, it does not scroll", async ({
		page,
	}) => {
		await page.setViewportSize({ width: 320, height: 256 });
		await openGallery(page);
		const dialogs = section(page, DARK, "Confirm dialog");
		// The tallest of the real ones: a subject, three sentences, an undo line and a failure's alert would not fit either.
		await dialogs.getByRole("button", { name: "Stop a job…" }).focus();
		await page.keyboard.press("Enter");
		const dialog = page.getByRole("alertdialog", { name: "Stop job 14?" });
		await expect(dialog).toBeVisible();
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(dialog.getByRole("alert")).toBeVisible({ timeout: 5000 });
		const room = await dialog.evaluate((el) => {
			const box = el.getBoundingClientRect();
			const body = el.querySelector(
				'[data-slot="confirm-body"]',
			) as HTMLElement;
			const buttons = [...el.querySelectorAll("button")].map((b) =>
				b.getBoundingClientRect(),
			);
			return {
				top: box.top,
				bottom: box.bottom,
				height: window.innerHeight,
				scrolls: body.scrollHeight > body.clientHeight,
				overflowY: getComputedStyle(body).overflowY,
				buttonsInSight: buttons.every(
					(b) => b.top >= 0 && b.bottom <= window.innerHeight,
				),
			};
		});
		expect(room.top).toBeGreaterThanOrEqual(0);
		expect(room.bottom).toBeLessThanOrEqual(room.height);
		expect(room.overflowY).toBe("auto");
		// Here the dialog needs more than the window has, so what is held back is held by its body, which scrolls.
		expect(room.scrolls).toBe(true);
		expect(room.buttonsInSight).toBe(true);
		// The words it holds are all there: its body scrolls to the end, and the last of them can be reached.
		await dialog.locator('[data-slot="confirm-body"]').evaluate((el) => {
			el.scrollTop = el.scrollHeight;
		});
		await expect(
			dialog.getByRole("button", { name: "Close" }),
		).toBeInViewport();
		await expect(
			dialog.getByRole("button", { name: "Try again" }),
		).toBeInViewport();
		// With room enough, it is not held back: all of it is shown and nothing scrolls.
		await page.setViewportSize({ width: 320, height: 450 });
		await expect
			.poll(() =>
				dialog.evaluate((el) => {
					const body = el.querySelector(
						'[data-slot="confirm-body"]',
					) as HTMLElement;
					return {
						scrolls: body.scrollHeight > body.clientHeight,
						inside: el.getBoundingClientRect().bottom <= window.innerHeight,
					};
				}),
			)
			.toEqual({ scrolls: false, inside: true });
	});

	test("Enter on the first button, and a press outside, are the safe choice", async ({
		page,
	}) => {
		await openGallery(page);
		const dialogs = section(page, DARK, "Confirm dialog");
		await dialogs.getByRole("button", { name: "Remove an artifact…" }).focus();
		await page.keyboard.press("Enter");
		const dialog = page.getByRole("alertdialog", {
			name: "Remove notes.md from this project?",
		});
		await expect(dialog).toBeVisible();
		await expect(dialog).toContainText(
			"You can bring notes.md back from History.",
		);
		await expect.poll(() => focused(page)).toMatchObject({ text: "Keep it" });
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await expect(said(page, "Confirm dialog")).toHaveText(
			"Last action: kept notes.md",
		);

		await dialogs.getByRole("button", { name: "Restore a version…" }).click();
		await expect(
			page.getByRole("alertdialog", { name: "Restore Figure-2 to version 2?" }),
		).toBeVisible();
		// A press on the scrim, outside the dialog, once the dialog is ready: the safe choice has focus.
		await expect
			.poll(() => focused(page))
			.toMatchObject({ tag: "button", text: expect.any(String) });
		await page.waitForTimeout(100);
		await page.mouse.click(4, 4);
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		await expect(said(page, "Confirm dialog")).toHaveText(
			"Last action: kept version 3 as the newest",
		);
	});

	test("opened with the mouse, the safe choice shows its ring at once, and so does Close after a failure; what focus goes back to shows none", async ({
		page,
	}) => {
		await openGallery(page);
		const dialogs = section(page, DARK, "Confirm dialog");
		const opener = dialogs.getByRole("button", { name: "Stop a job…" });
		const dialog = page.getByRole("alertdialog", { name: "Stop job 14?" });
		const shown = async () => ({
			text: (await focused(page))?.text,
			ring: (await ring(page.locator(":focus"))).style,
		});
		await opener.click();
		await expect.poll(shown).toEqual({ text: "Keep running", ring: "solid" });
		await dialog.getByRole("button", { name: "Keep running" }).click();
		await expect(dialog).toHaveCount(0);
		await expect.poll(shown).toEqual({ text: "Stop a job…", ring: "none" });

		// Enter acts on the safe choice, which is what its ring says.
		await opener.click();
		await expect.poll(shown).toEqual({ text: "Keep running", ring: "solid" });
		await page.keyboard.press("Enter");
		await expect(said(page, "Confirm dialog")).toHaveText(
			"Last action: Job 14 keeps running",
		);
		await expect(dialog).toHaveCount(0);

		await opener.click();
		await dialog.getByRole("button", { name: "Stop job" }).click();
		await expect(dialog.getByRole("alert")).toBeVisible();
		await expect.poll(shown).toEqual({ text: "Close", ring: "solid" });
	});

	test("confirming runs: it is announced, Close stays usable, a press outside does nothing, a failure puts focus on Close, and trying again ends on the line that records it", async ({
		page,
	}) => {
		await page.clock.install();
		await openGallery(page);
		const dialogs = section(page, DARK, "Confirm dialog");
		const opener = dialogs.getByRole("button", { name: "Stop a job…" });
		await opener.focus();
		await page.keyboard.press("Enter");
		const dialog = page.getByRole("alertdialog", { name: "Stop job 14?" });
		await page.keyboard.press("Tab");
		await expect.poll(() => focused(page)).toMatchObject({ text: "Stop job" });
		// It works for as long as this looks at it, also on a slow machine.
		await hold(page);
		await page.keyboard.press("Enter");
		// Working: the acting button takes the host's word and is busy, and a polite status says it once. The status is outside
		// everything that is busy: assistive technology may hold back what changes inside a busy part until it stops, and by then
		// the word would be gone.
		const working = dialog.getByRole("button", { name: "Stopping…" });
		await expect(working).toHaveAttribute("aria-busy", "true");
		await expect(dialog).not.toHaveAttribute("aria-busy");
		await expect(dialog.getByRole("status")).toHaveText("Stopping…");
		expect(
			await page.evaluate(() => {
				const open = document.querySelector('[role="alertdialog"]');
				const status = open?.querySelector('[data-slot="confirm-status"]');
				return {
					insideBusy: status?.closest('[aria-busy="true"]') !== null,
					busy: [...(open?.querySelectorAll('[aria-busy="true"]') ?? [])].map(
						(el) => el.tagName.toLowerCase(),
					),
				};
			}),
		).toEqual({ insideBusy: false, busy: ["button"] });
		// While it works the safe button reads "Close" and is usable, and a line says closing does not cancel.
		const close = dialog.getByRole("button", { name: "Close" });
		await expect(close).toBeVisible();
		await expect(close).not.toHaveAttribute("aria-disabled", "true");
		await expect(dialog).toContainText("What you asked for still happens.");
		await expect(dialog).not.toContainText("does not cancel");
		// A press outside during that time does nothing and moves no focus.
		await page.mouse.click(4, 4);
		await expect(dialog).toBeVisible();
		expect(await focused(page)).toMatchObject({ text: "Stopping…" });
		await page.clock.resume();

		// Failed: the alert reads the message, and focus goes to "Close", the safe button.
		await expect(dialog.getByRole("alert")).toHaveText(
			"Studio did not hear back from Job 14. It may still be running. Its row in Jobs shows its state.",
		);
		await expect(
			dialog.getByRole("button", { name: "Try again" }),
		).toBeVisible();
		await expect.poll(() => focused(page)).toMatchObject({ text: "Close" });
		await page.keyboard.press("Tab");
		await expect.poll(() => focused(page)).toMatchObject({ text: "Try again" });
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await expect(said(page, "Confirm dialog")).toHaveText(
			"Last action: stopped Job 14",
		);
		// After the action, focus is on the line that records it, which does nothing on Enter, not on the button that opened it.
		await expect
			.poll(() => focused(page))
			.toMatchObject({ tag: "p", text: "Last action" });
		await page.keyboard.press("Enter");
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
	});

	test("the dialog is an alertdialog: its message is read when it opens", async ({
		page,
	}) => {
		await openGallery(page);
		await section(page, DARK, "Confirm dialog")
			.getByRole("button", { name: "Remove an artifact…" })
			.click();
		const dialog = page.getByRole("alertdialog", {
			name: "Remove notes.md from this project?",
		});
		await expect(dialog).toBeVisible();
		await expect(dialog).toHaveAccessibleDescription(
			/notes\.md leaves the project\. Its file stays in the project folder\..*bring notes\.md back from History/s,
		);
		await expect(dialog).not.toHaveAttribute("aria-busy");
	});

	test("confirming and cancelling send focus to different places", async ({
		page,
	}) => {
		await openGallery(page);
		const dialogs = section(page, DARK, "Confirm dialog");
		const remove = dialogs.getByRole("button", { name: "Remove an artifact…" });
		// Cancelled: back to the button that opened it.
		await remove.focus();
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Remove an artifact…" });
		// Confirmed: to the line that records the result.
		await page.keyboard.press("Enter");
		await page.keyboard.press("Tab");
		await expect.poll(() => focused(page)).toMatchObject({ text: "Remove" });
		await page.keyboard.press("Enter");
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ tag: "p", text: "Last action" });
	});

	test("Escape while the action works closes the window and does not cancel what was started", async ({
		page,
	}) => {
		await openGallery(page);
		const dialogs = section(page, DARK, "Confirm dialog");
		await dialogs.getByRole("button", { name: "Stop a job…" }).focus();
		await page.keyboard.press("Enter");
		const dialog = page.getByRole("alertdialog", { name: "Stop job 14?" });
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(
			dialog.getByRole("button", { name: "Stopping…" }),
		).toHaveAttribute("aria-busy", "true");
		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(said(page, "Confirm dialog")).toHaveText(
			"Last action: closed the window; Job 14 is still being stopped",
		);
		// The request was not cancelled: it ends after the window has gone.
		await expect(said(page, "Confirm dialog")).toHaveText(
			"Last action: Job 14 did not answer, and the window was closed",
		);
		await expect
			.poll(() => focused(page))
			.toMatchObject({ text: "Stop a job…" });
	});
});

test.describe("list rows", () => {
	const explorer = (page: Page) =>
		section(page, DARK, "List row").getByRole("listbox", { name: "Explorer" });

	test("one tab stop on the current row; arrows, Home and End move and wrap; Enter opens", async ({
		page,
	}) => {
		await openGallery(page);
		const list = explorer(page);
		await expect(list.locator('[role="option"][tabindex="0"]')).toHaveCount(1);
		// Tab enters the list on the selected row (RNA-001), not on the row in view (rfam-pilot.csv) or the first.
		await expect(list.locator('[role="option"][tabindex="0"]')).toContainText(
			"RNA-001",
		);
		await list.getByRole("option").first().focus();
		await page.keyboard.press("ArrowUp");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "option",
				text: expect.stringContaining("Job 14"),
			});
		await page.keyboard.press("ArrowDown");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("rfam-pilot.csv"),
			});
		await page.keyboard.press("End");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("Job 14"),
			});
		await page.keyboard.press("Home");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		const figure = list.getByRole("option", { name: /^Figure-2/ });
		await expect(figure).toHaveAttribute("aria-selected", "true");
		await expect(figure).toHaveAttribute("aria-current", "true");
		await expect(said(page, "List row")).toHaveText(
			"Last action: opened Figure-2",
		);
		// The tab stop follows the focus: Tab out and Shift+Tab back lands on the same row.
		await page.keyboard.press("Tab");
		await page.keyboard.press("Shift+Tab");
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("Figure-2"),
			});
		await expect(list.locator('[role="option"][tabindex="0"]')).toHaveCount(1);
	});

	// Delete on a row asks, as removing anything else does: the dialog opens with "Keep it" focused, and Tab leads to "Remove".
	const removeFocused = async (page: Page) => {
		// The dialog is gone a moment before focus is back on a row; a key pressed in between reaches no row.
		await expect.poll(() => focused(page)).toMatchObject({ role: "option" });
		await page.keyboard.press("Delete");
		await expect(page.getByRole("alertdialog")).toBeVisible();
		await expect.poll(() => focused(page)).toMatchObject({ text: "Keep it" });
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
	};

	test("Delete asks first: the row stays until the person says Remove, and Keep it changes nothing", async ({
		page,
	}) => {
		await openGallery(page);
		const list = explorer(page);
		const figure = list.getByRole("option", { name: /^Figure-2/ });
		await figure.focus();
		await page.keyboard.press("Delete");
		const dialog = page.getByRole("alertdialog", {
			name: "Remove Figure-2 from this project?",
		});
		await expect(dialog).toBeVisible();
		await expect(dialog).toContainText(
			"You can bring Figure-2 back from History.",
		);
		// The row is still there while the question is open (the list is hidden from assistive technology behind it).
		await expect(
			page.locator(
				'section[data-theme="dark"] [aria-label="Explorer"] [role="option"]',
			),
		).toHaveCount(7);
		await page.keyboard.press("Enter");
		await expect(dialog).toHaveCount(0);
		await expect(list.getByRole("option")).toHaveCount(7);
		await expect(said(page, "List row")).toHaveText(
			"Last action: kept Figure-2",
		);
		// Keeping it puts focus back on the row, with its ring.
		await expect.poll(() => focused(page)).toMatchObject({ role: "option" });
		await expect(figure).toBeFocused();
		expect((await ring(page.locator(":focus"))).style).toBe("solid");
	});

	test("confirming removes the row; focus goes to the row that took its place, else the previous, else the list", async ({
		page,
	}) => {
		await openGallery(page);
		const list = explorer(page);
		await list.getByRole("option", { name: /^Figure-2/ }).focus();
		await removeFocused(page);
		await expect(list.getByRole("option")).toHaveCount(6);
		await expect(said(page, "List row")).toHaveText(
			"Last action: removed Figure-2",
		);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("Figure-3"),
			});
		expect((await ring(page.locator(":focus"))).style).toBe("solid");

		await page.keyboard.press("End");
		await removeFocused(page);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				text: expect.stringContaining("notes.md"),
			});

		for (let n = 0; n < 5; n++) await removeFocused(page);
		const group = section(page, DARK, "List row").getByRole("group", {
			name: "Explorer",
		});
		await expect(group.getByText("Nothing is open here.")).toBeVisible();
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "group",
				text: "Explorer",
			});
		expect((await ring(page.locator(":focus"))).style).toBe("solid");
	});

	test("a held Delete asks once; on a Mac Command+Backspace asks too, and Backspace alone does nothing", async ({
		page,
	}) => {
		await openGallery(page);
		const list = explorer(page);
		const row = list.getByRole("option", { name: /^RNA-001/ });
		await row.focus();
		// A key held down repeats keydown: the repeats are not asks.
		await row.evaluate((el) => {
			for (let n = 0; n < 3; n++)
				el.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Delete",
						repeat: true,
						bubbles: true,
						cancelable: true,
					}),
				);
		});
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		await page.keyboard.press("Backspace");
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
		await page.keyboard.press("Meta+Backspace");
		await expect(page.getByRole("alertdialog")).toHaveCount(mac ? 1 : 0);
		if (mac) {
			await page.keyboard.press("Enter");
			await expect(page.getByRole("alertdialog")).toHaveCount(0);
			await expect(list.getByRole("option")).toHaveCount(7);
		}
	});

	test("when the host removes the focused row, focus goes to the next row and never to the page", async ({
		page,
	}) => {
		await openGallery(page);
		const list = explorer(page);
		// The host's own removal, with nobody asking: the row goes after a moment, as when a file is deleted outside Studio.
		await list.getByRole("option", { name: /^RNA-001/ }).focus();
		await section(page, DARK, "List row")
			.getByRole("button", { name: "Remove RNA-001 from outside Studio" })
			.evaluate((el) => (el as HTMLButtonElement).click());
		await expect(list.getByRole("option")).toHaveCount(6);
		await expect
			.poll(() => focused(page))
			.toMatchObject({
				role: "option",
				text: expect.stringContaining("Figure-2"),
			});
	});

	test("the same resource in two lists has two ids on the page: every id is unique", async ({
		page,
	}) => {
		await openGallery(page);
		// The two lists really hold the same row ids (the host's own), so that this is the case and not a lucky one.
		const shared = await page.evaluate(() => {
			const ids = (name: string) =>
				[
					...document.querySelectorAll(
						`section[aria-label="Dark theme"] [role="listbox"][aria-label="${name}"] [data-row-id]`,
					),
				].map((row) => row.getAttribute("data-row-id"));
			const history = ids("History");
			return ids("Explorer").filter((id) => history.includes(id));
		});
		expect(shared).toEqual(["r1", "r2"]);
		// Both themes, every list, every dialog: no id is on the page twice.
		const twice = await page.evaluate(() => {
			const seen = new Map<string, number>();
			for (const el of document.querySelectorAll("[id]"))
				seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
			return [...seen].filter(([, n]) => n > 1).map(([id]) => id);
		});
		expect(twice).toEqual([]);
	});

	test("the row in view says so in its name, after the name; no other row does", async ({
		page,
	}) => {
		await openGallery(page);
		// The name is the visible words in the order they are read: "in view" follows the name, and the version follows it.
		const rows = await page.evaluate(() =>
			[
				...document.querySelectorAll(
					'section[aria-label="Dark theme"] [role="listbox"] [role="option"]',
				),
			].map((row) => ({
				inView: row.hasAttribute("data-in-view"),
				current: row.getAttribute("aria-current"),
				name: row.getAttribute("aria-label") ?? row.textContent ?? "",
			})),
		);
		const inView = rows.filter((row) => row.inView);
		expect(inView.length).toBeGreaterThan(0);
		for (const row of inView) {
			expect(row.current).toBe("true");
			expect(row.name, row.name).toMatch(/^[^,]+, in view(, |$)/);
		}
		for (const row of rows.filter((r) => !r.inView))
			expect(row.name, row.name).not.toMatch(/\bin view\b/);
		// The one in the Explorer, read as assistive technology reads it.
		await expect(
			explorer(page).getByRole("option", {
				name: "rfam-pilot.csv, in view, version 2",
			}),
		).toHaveCount(1);
	});

	test("a count of 0 after a row's name is drawn and named; a count never leaves a bare digit beside the name", async ({
		page,
	}) => {
		await openGallery(page);
		const counts = section(page, DARK, "List row").getByRole("listbox", {
			name: "Counts",
		});
		await expect(counts.getByRole("option")).toHaveCount(2);
		await expect(
			counts.getByRole("option", { name: "Open comments, 3", exact: true }),
		).toHaveCount(1);
		const zero = counts.getByRole("option", {
			name: "Resolved comments, 0",
			exact: true,
		});
		await expect(zero).toHaveCount(1);
		// The 0 is in the trailing slot, at the row's end, and is not a loose piece of text between the icon and the name.
		const parts = await zero.evaluate((row) => {
			const loose = [...row.childNodes].filter(
				(node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
			);
			const slot = [...row.children].find(
				(el) => el.textContent?.trim() === "0",
			);
			const name = row.querySelector("span.truncate") as HTMLElement;
			return {
				loose: loose.length,
				slotRight: slot?.getBoundingClientRect().right ?? 0,
				nameRight: name.getBoundingClientRect().right,
				rowRight: row.getBoundingClientRect().right,
			};
		});
		expect(parts.loose).toBe(0);
		expect(parts.slotRight).toBeGreaterThan(parts.nameRight);
		expect(parts.rowRight - parts.slotRight).toBeLessThan(16);
	});

	test("loading, empty and error", async ({ page }) => {
		await openGallery(page);
		const rows = section(page, DARK, "List row");
		const loading = rows.getByRole("group", { name: "Loading list" });
		await expect(loading).toHaveAttribute("aria-busy", "true");
		await expect(loading.locator(".animate-pulse")).toHaveCount(3);
		await expect(
			rows
				.getByRole("group", { name: "Empty list" })
				.getByText(
					"No history yet. Changes appear here when somebody makes one.",
				),
		).toBeVisible();
		const failed = rows.getByRole("group", { name: "List that failed" });
		await expect(failed.getByRole("alert")).toHaveText(
			"History could not be read: another program is using the project folder.",
		);
		await expect(failed.getByRole("button", { name: "Retry" })).toBeVisible();
	});
});

// A placeholder keeps its room from the first frame (docs/design/design-system.md, section 6: a skeleton of its own shape after
// 200 ms). These read what follows at once, just before the skeleton is drawn, just after, and when nothing moves any more. The
// page's own clock stands still in between, so that a busy machine reads the same.
test.describe("loading keeps its room", () => {
	const openHeld = async (page: Page) => {
		await page.clock.install();
		await openGallery(page);
		await hold(page);
		// On a fast machine the page is younger than 200 ms here, and what loads there has no skeleton yet.
		await page.clock.runFor(1000);
	};
	const pulses = (what: Locator) => what.locator(".animate-pulse");
	/** Some time after the skeleton came. A transition runs by the browser's own clock, which nothing holds. */
	const later = async (page: Page) => {
		await page.clock.runFor(230);
		await page.evaluate(() =>
			Promise.allSettled(
				document
					.getAnimations()
					.filter((one) => one instanceof CSSTransition)
					.map((one) => one.finished),
			),
		);
	};

	for (const [title, what] of [
		["Reference chips", "a reference in a sentence"],
		["List row", "a list"],
	] as const)
		test(`${what}: what follows has not moved when the skeleton is drawn, and nothing pulses before it`, async ({
			page,
		}) => {
			await openHeld(page);
			const widget = section(page, DARK, title)
				.locator('[data-slot="loads-again"]')
				.first();
			const after = widget.locator('[data-slot="after"]');
			// It has loaded once already: the skeleton is there, and goes when it loads again.
			await expect(pulses(widget)).not.toHaveCount(0);
			await widget.getByRole("button", { name: "Load again" }).click();
			await expect(pulses(widget)).toHaveCount(0);
			const first = await after.boundingBox();
			expect(first).not.toBeNull();
			await page.clock.runFor(180);
			await expect(pulses(widget), "no skeleton before 200 ms").toHaveCount(0);
			expect(await after.boundingBox()).toEqual(first);
			await page.clock.runFor(40);
			await expect(
				pulses(widget),
				"the skeleton is there after it",
			).not.toHaveCount(0);
			expect(await after.boundingBox()).toEqual(first);
			await later(page);
			expect(await after.boundingBox()).toEqual(first);
		});

	test("a menu that is loading has its height from the first frame", async ({
		page,
	}) => {
		await openHeld(page);
		await section(page, DARK, "Menu")
			.getByRole("button", { name: "Loading menu" })
			.click();
		const menu = page.locator('[role="menu"][aria-busy="true"]');
		await expect(menu).toBeVisible();
		const height = () =>
			menu.evaluate((el) => el.getBoundingClientRect().height);
		const first = await height();
		expect(first).toBeGreaterThan(0);
		await page.clock.runFor(180);
		await expect(pulses(menu), "no skeleton before 200 ms").toHaveCount(0);
		expect(await height()).toBe(first);
		await page.clock.runFor(40);
		await expect(pulses(menu)).not.toHaveCount(0);
		expect(await height()).toBe(first);
		await later(page);
		expect(await height()).toBe(first);
	});
});

// What opens over the rest fades in and goes at once (docs/design/design-system.md, section 5.4). While it faded out it still
// had focus, so the next key was for what had just been dismissed.
test.describe("what has been dismissed takes nothing more", () => {
	/** As fast as a person goes on: the fade was 150 ms. */
	const PAUSES = [0, 40, 80, 120];
	/** Presses Escape in the page and, so many ms later, does what follows, however long the way to the page takes. */
	const escapeThen = (
		page: Page,
		pause: number,
		then: { key: string } | { at: { x: number; y: number } },
	) =>
		page.evaluate(
			async ([pause, then]) => {
				const key = (key: string) =>
					(document.activeElement ?? document.body).dispatchEvent(
						new KeyboardEvent("keydown", {
							key,
							code: key,
							bubbles: true,
							cancelable: true,
						}),
					);
				key("Escape");
				await new Promise((resolve) => setTimeout(resolve, pause));
				if ("key" in then) {
					const on = document.activeElement;
					// An untrusted key presses no button by itself.
					if (key(then.key) && on instanceof HTMLButtonElement) on.click();
				} else {
					const on = document.elementFromPoint(then.at.x, then.at.y);
					for (const type of ["pointerdown", "pointerup"])
						on?.dispatchEvent(
							new PointerEvent(type, { bubbles: true, cancelable: true }),
						);
					(on as HTMLElement | null)?.click();
				}
			},
			[pause, then] as const,
		);
	const middle = async (at: Locator) => {
		const box = await at.boundingBox();
		if (!box) throw new Error("it is not drawn");
		return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
	};

	for (const how of ["Enter", "a click"] as const) {
		test(`a menu: Escape on Close, then ${how}, and the tab stays`, async ({
			page,
		}) => {
			await openGallery(page);
			const tabs = section(page, DARK, "Tab strip").getByRole("tablist", {
				name: "Canvas tabs",
				exact: true,
			});
			const tab = tabs.getByRole("tab", { name: /Figure-2/ });
			const count = await tabs.getByRole("tab").count();
			for (const pause of PAUSES) {
				await tab.focus();
				await page.keyboard.press("ContextMenu");
				const close = page
					.getByRole("menu", { name: "Figure-2, tab menu" })
					.getByRole("menuitem", { name: /^Close(?! other)/ });
				await expect(close).toBeVisible();
				await close.focus();
				await expect(close).toBeFocused();
				await escapeThen(
					page,
					pause,
					how === "Enter" ? { key: "Enter" } : { at: await middle(close) },
				);
				await page.waitForTimeout(300);
				await expect(tabs.getByRole("tab"), `${pause} ms`).toHaveCount(count);
			}
		});

		test(`a question: Escape on Remove, then ${how}, and the row stays`, async ({
			page,
		}) => {
			await openGallery(page);
			const list = section(page, DARK, "List row").getByRole("listbox", {
				name: "Explorer",
			});
			const row = list.getByRole("option", { name: /^RNA-001/ });
			const count = await list.getByRole("option").count();
			const dialog = page.getByRole("alertdialog");
			for (const pause of PAUSES) {
				await row.focus();
				await page.keyboard.press("Delete");
				const remove = dialog.getByRole("button", { name: /^Remove/ });
				await expect(remove).toBeVisible();
				await remove.focus();
				await expect(remove).toBeFocused();
				await escapeThen(
					page,
					pause,
					how === "Enter" ? { key: "Enter" } : { at: await middle(remove) },
				);
				await page.waitForTimeout(300);
				await expect(list.getByRole("option"), `${pause} ms`).toHaveCount(
					count,
				);
			}
		});
	}
});
