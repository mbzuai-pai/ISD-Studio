// The agent panel's parts at /?shell, in a stand-in session that asks, waits and ends as a real one would: the composer and its
// tray (docs/design/workspace-interaction.md, section 2), the turns (section 3), a request (section 4), the panel's height and the
// composer strip (docs/design/design-system.md, section 4). What a runtime does is not tested here; there is none.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { hold } from "./clock";
import { failures, probe } from "./components-page";
import {
	DEV,
	goAndPress,
	layoutKey,
	MOD,
	messageField,
	openShell,
	region,
	settle,
	THEMES,
	toggle,
} from "./shell-page";

test.use({ baseURL: DEV });

const WIDE = { width: 1360, height: 860 };
const slot = (page: Page, name: string): Locator =>
	region(page, "agent").locator(`[data-slot="${name}"]`);
const button = (page: Page, name: string | RegExp): Locator =>
	region(page, "agent").getByRole("button", {
		name,
		exact: typeof name === "string",
	});
const heading = (page: Page) => slot(page, "request-card").getByRole("heading");
const chips = (page: Page) =>
	slot(page, "composer-tray").locator("[data-slot=ref-chip]:visible");
const turns = (page: Page) => region(page, "agent").getByRole("log");
/** Another thing is selected in the viewer. */
const select = (page: Page) =>
	page.getByRole("button", { name: "Stand-in selection control" }).click();
const boxOf = async (at: Locator) => {
	const b = await at.boundingBox();
	if (!b) throw new Error("it is not drawn");
	return b;
};
/** After the next frame has been drawn: a change of size is told between two of them. */
const drawn = (page: Page) =>
	page.evaluate(async () => {
		for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
	});
/** How far the turns, or what scrolls, are from their end. */
const fromEnd = (page: Page) =>
	turns(page).evaluate(
		(el) => el.scrollHeight - el.clientHeight - el.scrollTop,
	);

test.describe("the composer", () => {
	test("Enter sends, Shift+Enter starts a line, and the Enter that ends a composition does neither", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		const field = messageField(page);
		await field.focus();
		await page.keyboard.type("one");
		await page.keyboard.press("Shift+Enter");
		await page.keyboard.type("two");
		await expect(field).toHaveValue("one\ntwo");
		// While text is composed; and WebKit's, which comes after the composition has ended.
		for (const init of [{ isComposing: true }, { keyCode: 229 }])
			expect(
				await field.evaluate(
					(el, init) =>
						el.dispatchEvent(
							new KeyboardEvent("keydown", {
								key: "Enter",
								bubbles: true,
								cancelable: true,
								...init,
							}),
						),
					init,
				),
				"the key is left to the field",
			).toBe(true);
		await expect(field).toHaveValue("one\ntwo");
		await page.keyboard.press("Enter");
		await expect(field).toHaveValue("");
		await expect(slot(page, "person-message").last()).toContainText("one\ntwo");
		await expect(field).toBeFocused();
	});

	test("where Mod+Enter is the key that sends, Enter does not, and Mod+Enter does", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		// The setting comes with B04: until then the rule itself is asked, as the development server serves it.
		const sent = await page.evaluate(async () => {
			const at = "/src/design-system/components/Composer.tsx";
			const { sends } = await import(/* @vite-ignore */ at);
			const press = (init: KeyboardEventInit, sendKey: string) => {
				const nativeEvent = new KeyboardEvent("keydown", {
					key: "Enter",
					...init,
				});
				return sends(
					{
						key: "Enter",
						shiftKey: nativeEvent.shiftKey,
						altKey: nativeEvent.altKey,
						metaKey: nativeEvent.metaKey,
						ctrlKey: nativeEvent.ctrlKey,
						keyCode: 13,
						defaultPrevented: false,
						nativeEvent,
					},
					sendKey,
				);
			};
			return [
				press({}, "Mod+Enter"),
				press({ metaKey: true }, "Mod+Enter"),
				press({ ctrlKey: true }, "Mod+Enter"),
				press({}, "Enter"),
				press({ shiftKey: true }, "Enter"),
			];
		});
		expect(sent).toEqual([false, true, true, true, false]);
	});

	test("Mod+Enter sends too", async ({ page }) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await messageField(page).fill("three");
		await page.keyboard.press(`${MOD}+Enter`);
		await expect(slot(page, "person-message").last()).toContainText("three");
	});

	test("with nothing written Send stays where it is, can be reached, and says why when it is pressed", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		const send = button(page, "Send");
		const before = await slot(page, "person-message").count();
		await expect(send).toHaveAttribute("aria-disabled", "true");
		await expect(send).toHaveAccessibleDescription("Write a message first");
		const said = slot(page, "composer").getByRole("status");
		await expect(said).toBeEmpty();
		const height = async () =>
			(await slot(page, "composer").boundingBox())?.height;
		const was = await height();
		await messageField(page).focus();
		await page.keyboard.press("Enter");
		await expect(said).toHaveText("Write a message first");
		// It is heard, and nothing moves for it: that the box is empty one sees.
		expect(await height()).toBe(was);
		await page.keyboard.type("x");
		await expect(said).toBeEmpty();
		await expect(send).not.toHaveAttribute("aria-disabled");
		await page.keyboard.press("Backspace");
		// Playwright waits for a button that is not available; a person does not.
		await send.click({ force: true });
		await expect(said).toHaveText("Write a message first");
		await expect(slot(page, "person-message")).toHaveCount(before);
	});

	test("a press on Send or Stop leaves the caret in the message, and so does one on the card outside its controls", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		const field = messageField(page);
		await field.focus();
		await page.keyboard.type("go");
		await button(page, "Send").click();
		await expect(field).toBeFocused();
		await expect(button(page, "Stop")).toBeVisible();
		await button(page, "Stop").click();
		await expect(field).toBeFocused();
		await page.evaluate(() => (document.activeElement as HTMLElement).blur());
		const card = await boxOf(slot(page, "composer"));
		const model = await boxOf(slot(page, "model"));
		// Under the row of controls: between two of them there may be a pixel or none, as wide as the letters are.
		await page.mouse.click(model.x - 6, card.y + card.height - 4);
		await expect(field).toBeFocused();
	});

	test("the message grows from two lines to eight and then scrolls, and its card shows that the person is in it", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 1000, agent: "finished" });
		const field = messageField(page);
		const line = 21;
		expect((await boxOf(field)).height).toBe(2 * line + 16);
		await field.focus();
		const card = slot(page, "composer");
		await expect(card).toHaveCSS("box-shadow", /0px 0px 0px 1.5px/);
		for (let i = 1; i < 6; i++) await page.keyboard.press("Shift+Enter");
		expect((await boxOf(field)).height).toBe(6 * line + 16);
		for (let i = 6; i < 20; i++) await page.keyboard.press("Shift+Enter");
		expect((await boxOf(field)).height).toBe(8 * line + 16);
		expect(
			await field.evaluate((el) => el.scrollHeight - el.clientHeight),
		).toBeGreaterThan(line);
	});
});

test.describe("the tray", () => {
	test("the chip follows what is selected until the person writes; then a new selection is offered and changes nothing by itself", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		const following = slot(page, "composer").locator("[data-following]");
		await expect(following).toHaveText("RNA-001 Stem 3");
		await expect(following.getByRole("button").first()).toHaveAccessibleName(
			"Current selection, RNA-001 Stem 3, follows what you select",
		);
		await select(page);
		await expect(chips(page)).toHaveText(["RNA-001:12"]);
		await expect(following).toHaveCount(1);
		await messageField(page).fill("Is it paired?");
		await expect(following).toHaveCount(0);
		await select(page);
		await expect(chips(page)).toHaveText(["RNA-001:12"]);
		const offer = slot(page, "composer").getByRole("group", {
			name: "New selection: RNA-004 Loop 2",
		});
		await expect(
			offer.getByText("New selection:", { exact: true }),
		).toBeVisible();
		await expect(offer.getByRole("button")).toHaveText([
			"Use RNA-004 Loop 2 instead",
			"Add it",
		]);
		await offer.getByRole("button", { name: "Add it: RNA-004 Loop 2" }).click();
		await expect(chips(page)).toHaveText(["RNA-001:12", "RNA-004 Loop 2"]);
		await expect(offer).toHaveCount(0);
	});

	test("a kept selection stays when something else is selected", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await button(page, "Keep this selection").click();
		await select(page);
		await expect(chips(page)).toHaveText(["RNA-001 Stem 3"]);
		await button(page, "Use RNA-001:12 instead").click();
		await expect(chips(page)).toHaveText(["RNA-001:12"]);
	});

	test("the view's switch stands first and does not move; off, it says so, and a selection is offered and not attached", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		const view = region(page, "agent").getByRole("switch", {
			name: "Agent sees your view",
		});
		const at = await boxOf(view);
		await expect(view).toBeChecked();
		await expect(slot(page, "view-chip")).toHaveText("Your view · 2 tabs");
		await view.click();
		await expect(view).not.toBeChecked();
		await expect(slot(page, "view-chip")).toHaveText("Your view · off");
		expect(await boxOf(view)).toEqual(at);
		await select(page);
		await expect(chips(page)).toHaveText(["RNA-001 Stem 3"]);
		await expect(slot(page, "offer")).toHaveCount(2);
	});

	test("what went with a message is in its bubble, and is offered again and not sent again", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await messageField(page).fill("Is it conserved?");
		await button(page, "Send").click();
		const sent = slot(page, "person-message").last();
		await expect(sent.locator("[data-slot=ref-chip]")).toHaveText([
			"RNA-001 Stem 3",
		]);
		await expect(chips(page)).toHaveCount(0);
		await expect(slot(page, "offer")).toHaveText(["RNA-001 Stem 3"]);
		// Its plus says that it can be added. Why it is offered is in its name.
		await expect(slot(page, "offered")).toHaveText("RNA-001 Stem 3");
		await expect(slot(page, "offered").locator("svg")).toHaveCount(1);
		await expect(slot(page, "offered")).toHaveAccessibleName(
			"Still selected: RNA-001 Stem 3",
		);
		await slot(page, "offer").click();
		await expect(chips(page)).toHaveText(["RNA-001 Stem 3"]);
	});

	test("two rows of chips and then how many more, and one row while a request waits; the selection stays in sight", async ({
		page,
	}) => {
		const rows = (page: Page) =>
			slot(page, "composer-tray")
				.locator("ul > li:visible")
				.evaluateAll(
					(all) =>
						new Set(
							all.map((el) => {
								const b = el.getBoundingClientRect();
								return Math.round((b.top + b.bottom) / 2 / 8);
							}),
						).size,
				);
		const more = button(page, /^\d+ more attached\. Show (it|them)$/);
		const fill = async () => {
			await messageField(page).fill("Compare these");
			for (let i = 0; i < 5; i++) {
				await select(page);
				await slot(page, "offer").last().click();
			}
			await messageField(page).blur();
			await page.mouse.move(600, 500);
		};
		await openShell(page, { ...WIDE, agent: "finished" });
		await fill();
		await expect(more).toBeVisible();
		expect(await rows(page)).toBe(2);
		const shown = await chips(page).count();
		await expect(more).toHaveText(`+${6 - shown} more`);
		await more.click();
		await expect(chips(page)).toHaveCount(6);
		await button(page, "Show fewer").click();

		await openShell(page, { ...WIDE, agent: "needs-you" });
		expect(await rows(page)).toBe(1);
		await expect(chips(page)).toHaveText(["RNA-001 Stem 3"]);
		await expect(more).toHaveCount(0);
		await fill();
		await expect(more).toBeVisible();
		expect(await rows(page)).toBe(1);
	});

	test("a chip that nearly fits its row is cut and not put away; the view's chip before it says less and is never cut", async ({
		page,
	}) => {
		/** The words of the view's chip that a person sees, and whether one of them is cut. */
		const view = slot(page, "view-chip-main");
		const words = () =>
			view.evaluate((el) => {
				const box = el.getBoundingClientRect();
				const seen: string[] = [];
				const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
				for (let node = walk.nextNode(); node; node = walk.nextNode())
					for (const { 0: word, index } of (node.textContent ?? "").matchAll(
						/\S+/g,
					)) {
						const range = document.createRange();
						range.setStart(node, index);
						range.setEnd(node, index + word.length);
						const b = range.getBoundingClientRect();
						const at = document.elementFromPoint(
							b.x + b.width / 2,
							b.y + b.height / 2,
						);
						if (!at || !el.contains(at)) continue;
						// What is there for a screen reader alone is a box of 1 px.
						if ((node.parentElement?.offsetWidth ?? 0) < 2) continue;
						seen.push(b.right <= box.right + 0.5 ? word : `${word} is cut`);
					}
				return seen.join(" ");
			});
		await openShell(page, WIDE);
		expect(await words()).toBe("Your view · 2 tabs");
		// 340 px is the panel's least width, 60 less than it opens with.
		await openShell(page, {
			...WIDE,
			stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 340 } },
		});
		expect((await boxOf(region(page, "agent"))).width).toBeLessThan(345);
		await expect(chips(page)).toHaveCount(1);
		// A name that is longer than the row has room for.
		for (let i = 0; i < 3; i++) await select(page);
		await expect(chips(page)).toHaveText(["RNA-004 Pseudoknot 1"]);
		const [chip, tray] = [
			await boxOf(chips(page)),
			await boxOf(slot(page, "composer-tray")),
		];
		expect(chip.x + chip.width).toBeLessThanOrEqual(tray.x + tray.width - 11);
		expect(
			await chips(page)
				.locator(".truncate")
				.evaluate((el) => el.scrollWidth > el.clientWidth),
		).toBe(true);
		await expect(button(page, "Keep this selection")).toBeInViewport({
			ratio: 1,
		});
		// "Your view" without its count, which stays in the name.
		expect(await words()).toBe("Your view");
		await expect(view).toHaveAccessibleName("Your view · 2 tabs");
		// Even where it has next to no room it is cut between two words.
		const seen: string[] = [];
		for (let width = 130; width >= 90; width -= 5) {
			// On the chip itself: the tray takes a width off the list's own items each time it measures.
			await slot(page, "view-chip").evaluate((el, most) => {
				(el as HTMLElement).style.maxWidth = `${most}px`;
			}, width);
			seen.push(await words());
		}
		expect(new Set(seen)).toEqual(new Set(["Your view", "Your"]));
	});

	test("a font that comes late changes how wide the words are, and the tray is measured again", async ({
		page,
	}) => {
		// One row of chips, and as little room for it as there is.
		const narrow = {
			...WIDE,
			stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 340 } },
		};
		const tray = () =>
			slot(page, "composer-tray").evaluate((el) =>
				[...el.querySelectorAll("li")].map((li) => [
					li.checkVisibility(),
					li.hasAttribute("data-short"),
					Math.round(li.getBoundingClientRect().width),
				]),
			);
		await openShell(page, narrow);
		const withFont = await tray();
		// Until the font is there the words stand in one with wide letters.
		let come = () => {};
		const held = new Promise<void>((resolve) => {
			come = resolve;
		});
		await page.route(/inter-latin-.*\.woff2/, async (route) => {
			await held;
			await route.continue();
		});
		await page.route(/\?shell/, async (route) => {
			const response = await route.fetch();
			await route.fulfill({
				response,
				body: (await response.text()).replace(
					"</head>",
					"<style>:root { --font: Inter, monospace !important; }</style></head>",
				),
			});
		});
		await page.goto(page.url());
		await expect(slot(page, "view-chip")).toBeVisible();
		expect(await tray()).not.toEqual(withFont);
		come();
		await expect.poll(tray).toEqual(withFont);
	});

	test("a preview opens for a pointer that moves onto its chip, and not for one that a chip comes to rest under", async ({
		page,
	}) => {
		const hold = async () => {
			await openShell(page, { ...WIDE, agent: "working" });
			await messageField(page).fill("Then the next family");
			await page.keyboard.press("Enter");
			await expect(slot(page, "person-message").last()).toHaveAttribute(
				"data-state",
				"held",
			);
		};
		const chip = slot(page, "person-message")
			.last()
			.locator("[data-slot=ref-chip-main]");
		const peek = page.locator("[data-slot=peek-card]");
		await hold();
		const b = await boxOf(chip);
		const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
		// The pointer rests at the chip's place before the chip is there.
		await page.mouse.move(600, 500);
		await openShell(page, { ...WIDE, agent: "working" });
		await page.mouse.move(at.x, at.y);
		await messageField(page).fill("Then the next family");
		await page.keyboard.press("Enter");
		await expect(slot(page, "person-message").last()).toHaveAttribute(
			"data-state",
			"held",
		);
		expect(await boxOf(chip)).toEqual(b);
		await expect
			.poll(() => chip.evaluate((el) => el.matches(":hover")))
			.toBe(true);
		await page.waitForTimeout(700);
		await expect(peek).toHaveCount(0);
		// A hand that rests moves a pixel or two.
		await page.mouse.move(at.x + 2, at.y);
		await page.waitForTimeout(700);
		await expect(peek).toHaveCount(0);
		// It moves on the chip: now it points at it.
		await page.mouse.move(at.x + 9, at.y, { steps: 3 });
		await expect(peek).toBeVisible();
	});
});

test.describe("a request", () => {
	const answers = (page: Page) =>
		region(page, "agent").getByRole("group", { name: "Answers" });

	test("its four answers are alike: one size and one look, and none of them has focus", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		const all = answers(page).getByRole("button");
		// What the one covers that lasts stands on it. What "Allow once" lets happen the card says above.
		await expect(all).toHaveText([
			"Allow once",
			"Allow for this sessionthis command, every time",
			"Deny…",
			"Deny and stop",
		]);
		await page.mouse.move(600, 500);
		const looks = await all.evaluateAll((els) =>
			els.map((el) => {
				const s = getComputedStyle(el);
				const b = el.getBoundingClientRect();
				return [
					b.width,
					b.height,
					s.backgroundColor,
					s.color,
					s.fontWeight,
					s.boxShadow,
					s.textDecorationLine,
				].join(" ");
			}),
		);
		expect(new Set(looks).size).toBe(1);
		expect(
			await page.evaluate(
				() => !!document.activeElement?.closest("[data-slot=request-card]"),
			),
		).toBe(false);
	});

	test("one that comes takes no focus: the person types on, and Enter there holds the message", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		const field = messageField(page);
		await field.focus();
		await page.keyboard.type("Colour the map");
		await page.keyboard.press("Enter");
		await page.keyboard.type("and ");
		await expect(slot(page, "request-card")).toBeVisible({ timeout: 10_000 });
		await expect(field).toBeFocused();
		await page.keyboard.type("by family");
		await expect(field).toHaveValue("and by family");
		await expect(field).toHaveAttribute(
			"placeholder",
			"Answer first, or write for later",
		);
		await page.keyboard.press("Enter");
		const held = slot(page, "person-message").last();
		await expect(held).toHaveAttribute("data-state", "held");
		await expect(held).toContainText("and by family");
		await expect(slot(page, "request-card")).toBeVisible();
		// It goes back to the message to be changed.
		await held.getByRole("button", { name: "Edit" }).click();
		await expect(field).toHaveValue("and by family");
		await expect(field).toBeFocused();
		await expect(slot(page, "person-message").last()).toHaveAttribute(
			"data-state",
			"sent",
		);
	});

	test("one that takes another's place says so, has focus on its heading, and answers nothing for a second", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await expect(button(page, "Allow once")).toBeEnabled();
		const once = await boxOf(button(page, "Allow once"));
		const at = [once.x + once.width / 2, once.y + once.height / 2] as const;
		await page.mouse.click(...at);
		await expect(heading(page)).toHaveText(
			"Next request: Codex asks to run a command",
		);
		await expect(heading(page)).toBeFocused();
		const all = answers(page).getByRole("button");
		for (const answer of await all.all())
			await expect(answer).toHaveAttribute("aria-disabled", "true");
		// A second click, wherever it falls, and a second Enter.
		for (const answer of await all.all()) await answer.click({ force: true });
		await page.keyboard.press("Enter");
		await expect(slot(page, "answer-record")).toHaveCount(1);
		await expect(
			region(page, "agent").getByRole("group", { name: "Deny" }),
		).toHaveCount(0);
		for (const answer of await all.all())
			await expect(answer).not.toHaveAttribute("aria-disabled", {
				timeout: 3000,
			});
		await button(page, "Allow once").click();
		await expect(slot(page, "answer-record")).toHaveCount(2);
		await expect(slot(page, "request-card")).toHaveCount(0);
	});

	test("the unavailable answers look alike, also the one under the pointer", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await button(page, "Allow once").click();
		const all = answers(page).getByRole("button");
		await expect(all.first()).toHaveAttribute("aria-disabled", "true");
		await all.nth(1).hover({ force: true });
		const looks = await all.evaluateAll((els) =>
			els.map((el) => {
				const s = getComputedStyle(el);
				return `${el.getAttribute("aria-disabled")} ${s.backgroundColor} ${s.color} ${s.opacity}`;
			}),
		);
		expect(looks[0]).toMatch(/^true/);
		expect(new Set(looks).size).toBe(1);
	});

	test("Deny… asks why in the place of the answers; Escape and Back lead back to it, and Enter denies", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		const why = region(page, "agent").getByLabel("Why", { exact: true });
		for (const back of ["Escape", "Back"]) {
			await button(page, "Deny…").click();
			await expect(why).toBeFocused();
			await expect(answers(page)).toHaveCount(0);
			if (back === "Escape") await page.keyboard.press(back);
			else await button(page, back).click();
			await expect(button(page, "Deny…")).toBeFocused();
			await expect(slot(page, "answer-record")).toHaveCount(0);
		}
		await button(page, "Deny…").click();
		await page.keyboard.type("no network today");
		await page.keyboard.press("Enter");
		const record = slot(page, "answer-record");
		await expect(record).toHaveText(
			/^You denied this · \d\d:\d\dpip install umap-learn==0\.5\.7Your reason: no network today$/,
		);
		// The same command once more: it says so, with what was said to it before.
		await expect(heading(page)).toHaveText(
			"Asked again: Codex asks to run a command",
		);
		await expect(heading(page)).toBeFocused();
		await expect(slot(page, "request-card")).toContainText(
			/You denied this at \d\d:\d\d: no network today/,
		);
		await record.getByRole("button").click();
		await expect(record.locator("dl")).toContainText(
			"Your reasonno network todayIn your nameI said no to your request to run a command. My reason: …",
		);
	});

	test("after the last answer focus stays on its record, where Enter does nothing, and goes on to the summary", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await button(page, "Allow once").click();
		await expect(button(page, "Allow once")).not.toHaveAttribute(
			"aria-disabled",
			{ timeout: 3000 },
		);
		await goAndPress(button(page, "Allow once"));
		const record = slot(page, "answer-record").last();
		await expect(record).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(record).toBeFocused();
		await expect(slot(page, "live-line")).toContainText("Running:");
		const summary = slot(page, "turn-summary").last().getByRole("heading");
		await expect(summary).toHaveText(/^Done · /, { timeout: 10_000 });
		await expect(summary).toBeFocused();
	});

	test("a person who has gone on meanwhile is not moved", async ({ page }) => {
		await openShell(page, WIDE);
		await button(page, "Allow once").click();
		await expect(button(page, "Allow once")).not.toHaveAttribute(
			"aria-disabled",
			{ timeout: 3000 },
		);
		await goAndPress(button(page, "Allow once"));
		await messageField(page).focus();
		await expect(slot(page, "turn-summary").last()).toContainText("Done · ", {
			timeout: 10_000,
		});
		await expect(slot(page, "live-line")).toHaveCount(0);
		await expect(messageField(page)).toBeFocused();
	});

	test("with two waiting it says which one it shows, and any of them can be answered first", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: 2 });
		const card = slot(page, "request-card");
		await expect(card).toContainText("Request 1 of 2");
		await expect(card).toContainText("pip install umap-learn==0.5.7");
		await button(page, "Next request").click();
		await expect(card).toContainText("Request 2 of 2");
		await expect(card).toContainText("python analysis/embed.py");
		await button(page, "Allow once").click();
		// The other one takes its place, and says so.
		await expect(heading(page)).toHaveText(/^Next request: /);
		await expect(card).toContainText("pip install umap-learn==0.5.7");
		await expect(card).not.toContainText("Request 1 of");
	});

	test("Deny and stop ends the turn, and what was held comes back to the message", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await messageField(page).fill("Then the next family");
		await page.keyboard.press("Enter");
		await expect(slot(page, "person-message").last()).toHaveAttribute(
			"data-state",
			"held",
		);
		await button(page, "Deny and stop").click();
		await expect(slot(page, "turn-summary").last()).toContainText(
			"Stopped by you",
		);
		await expect(messageField(page)).toHaveValue("Then the next family");
		await expect(button(page, "Stop")).toHaveCount(0);
	});

	test("Mod+. stops from anywhere in the panel, and Escape does not", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await messageField(page).focus();
		await page.keyboard.press("Escape");
		await expect(slot(page, "request-card")).toBeVisible();
		await page.keyboard.press(`${MOD}+.`);
		await expect(slot(page, "request-card")).toHaveCount(0);
		await expect(slot(page, "turn-summary").last()).toContainText(
			"Stopped by you",
		);
	});

	test("an answer for the session shows on the limits' button", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await button(page, "Allow for this session").click();
		await expect(
			button(page, "Limits: Work in this project · 1 exception"),
		).toBeVisible();
	});
});

test.describe("the panel's height", () => {
	/** What the panel has given up at this height. */
	const gives = async (page: Page) =>
		page.evaluate(() => {
			const q = (s: string) =>
				document.querySelector<HTMLElement>(`[data-region=agent] ${s}`);
			const panel = q("[data-slot=conversation]");
			const composer = q("[data-slot=composer]");
			const card = q("[data-slot=request-card]")?.parentElement;
			const command = q("[data-slot=request-command] [role=group]");
			const reason = q("[data-slot=request-reason] [role=group]");
			const one = panel?.hasAttribute("data-one") ?? false;
			return {
				turns: one ? null : Math.round(q("[role=log]")?.clientHeight ?? 0),
				noTurns: panel?.hasAttribute("data-away") ?? false,
				composerLow: composer?.parentElement?.hasAttribute("data-low") ?? false,
				underTheAnswers: q("[data-slot=answers-say]")?.clientHeight,
				reason: Math.round((reason?.clientHeight ?? 0) / 20),
				command: command
					? command.scrollHeight - command.clientHeight <= 1
					: true,
				requestLow: card?.hasAttribute("data-low") ?? false,
				one,
				// The composer is always in view, whole.
				composerIn:
					(composer?.getBoundingClientRect().bottom ?? 0) <=
					(panel?.getBoundingClientRect().bottom ?? 0),
			};
		});

	test("what gives way to a request is in one order: the turns, its reason, the composer, its command, and what is left of the turns; the place for words under its answers never does", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 1300, requests: "long" });
		const steps: string[] = [];
		let turns = Number.POSITIVE_INFINITY;
		for (let height = 1300; height >= 420; height -= 10) {
			await page.setViewportSize({ width: 1360, height });
			await drawn(page);
			// The answers can be given again, or how the panel gave way would stay.
			const is = await gives(page);
			const at = `${height}`;
			expect(is.composerIn, at).toBe(true);
			expect(is.one, at).toBe(false);
			if (!is.noTurns) expect(is.turns, at).toBeGreaterThanOrEqual(52);
			expect(is.turns, at).toBeLessThanOrEqual(turns);
			turns = is.turns ?? 0;
			const step = is.noTurns
				? "no turns"
				: !is.command
					? "the command"
					: is.composerLow
						? "the composer"
						: is.reason < 5
							? "the reason"
							: "the turns";
			if (steps.at(-1) !== step) steps.push(step);
			// Each step has the ones before it, and until the last one the turns keep their least height.
			if (step !== "the turns") expect(is.reason, at).toBeLessThan(8);
			expect(is.underTheAnswers, at).toBe(32);
			if (["the command", "no turns"].includes(step))
				expect(is.composerLow, at).toBe(true);
		}
		expect(steps).toEqual([
			"the turns",
			"the reason",
			"the composer",
			"the command",
			"no turns",
		]);
	});

	test("with no request the turns keep 120 px, however much is written and has to be read before the first message", async ({
		page,
	}) => {
		// The least width, where what has to be read is highest.
		await openShell(page, {
			width: 1360,
			height: 900,
			agent: "idle",
			stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 340 } },
		});
		await button(page, "All it can do without asking").click();
		await messageField(page).fill(Array(12).fill("a line").join("\n"));
		// With focus in it a low panel shows the chips, and the turns give them their room for so long.
		await messageField(page).blur();
		let least = 900;
		let one = false;
		for (let height = 900; height >= 480; height -= 20) {
			await page.setViewportSize({ width: 1360, height });
			await drawn(page);
			const is = await gives(page);
			expect(is.composerIn, `${height}`).toBe(true);
			// Where one row for the message is not enough, all that is above it scrolls as one.
			if (is.one) expect(is.composerLow, `${height}`).toBe(true);
			else expect(is.turns, `${height}`).toBeGreaterThanOrEqual(120);
			least = Math.min(least, is.turns ?? least);
			one ||= is.one;
		}
		// It came down to that: the message took what there was, line by line.
		expect(least).toBeLessThan(120 + 21);
		expect(one).toBe(true);
	});

	test("at the smallest window with two regions a request's fixed parts and the composer are in sight", async ({
		page,
	}) => {
		await openShell(page, { width: 900, height: 640 });
		for (const part of [
			heading(page),
			slot(page, "request-card").getByText("pip install umap-learn==0.5.7"),
			button(page, "Allow once"),
			button(page, "Deny and stop"),
			messageField(page),
			button(page, "Stop"),
		])
			await expect(part).toBeInViewport({ ratio: 1 });
	});

	test(
		"in a low panel the composer is one row with " +
			", Stop and Send, and shows its chips while it has focus",
		async ({ page }) => {
			await openShell(page, { width: 720, height: 450, agent: "working" });
			await page.keyboard.press(`${MOD}+Shift+A`);
			await page.evaluate(() => (document.activeElement as HTMLElement).blur());
			const card = slot(page, "composer");
			const low = await boxOf(card);
			expect(low.height).toBeLessThanOrEqual(48);
			await expect(chips(page)).toHaveCount(0);
			for (const name of ["Attach, model and limits", "Stop", "Send"])
				await expect(button(page, name)).toBeInViewport({ ratio: 1 });
			await messageField(page).click();
			await expect(chips(page)).toHaveCount(1);
			// A press on what shows then does not put it away.
			await button(page, "Keep this selection").click();
			await expect(chips(page)).toHaveCount(1);
			await expect(button(page, "Keep this selection")).toHaveAttribute(
				"aria-pressed",
				"true",
			);
			const now = await boxOf(card);
			expect(now.y + now.height).toBe(low.y + low.height);
		},
	);

	test("what is written changes neither the request nor how the panel gives way", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 900 });
		for (const height of [900, 780, 740, 700, 660]) {
			await page.setViewportSize({ width: 1360, height });
			await messageField(page).fill("");
			await drawn(page);
			const before = await gives(page);
			const card = await boxOf(slot(page, "request-card"));
			await messageField(page).fill(Array(12).fill("a line").join("\n"));
			await drawn(page);
			const after = await gives(page);
			expect({ ...after, turns: 0 }, `${height}`).toEqual({
				...before,
				turns: 0,
			});
			expect((await boxOf(slot(page, "request-card"))).height).toBe(
				card.height,
			);
			// It grows into the room of the turns, to eight lines or until they have 72 px.
			const lines =
				((await boxOf(messageField(page))).height -
					(before.composerLow ? 12 : 16)) /
				21;
			expect(after.turns, `${height}`).toBeGreaterThanOrEqual(72);
			if (lines < (before.composerLow ? 3 : 8))
				expect(after.turns, `${height}`).toBeLessThan(72 + 21);
		}
	});
});

test.describe("the turns", () => {
	const latest = (page: Page) => slot(page, "latest");

	test("the newest is in sight and stays so; scrolling up stops that, and Latest says how much is new and leads back", async ({
		page,
	}) => {
		await page.clock.install();
		await openShell(page, { ...WIDE, agent: "finished" });
		expect(await fromEnd(page)).toBeLessThanOrEqual(1);
		await messageField(page).fill("Colour it");
		await page.keyboard.press("Enter");
		await expect(slot(page, "live-line")).toBeInViewport();
		// The turn goes no further until the person has scrolled, however long that takes here.
		await hold(page);
		expect(await fromEnd(page)).toBeLessThanOrEqual(1);
		const at = await boxOf(turns(page));
		await page.mouse.move(at.x + 100, at.y + 100);
		await page.mouse.wheel(0, -300);
		await expect(latest(page)).toBeVisible();
		const top = await turns(page).evaluate((el) => el.scrollTop);
		await page.clock.resume();
		await expect(slot(page, "request-card")).toBeVisible({ timeout: 10_000 });
		await expect(latest(page)).toHaveAccessibleName(/^Latest, \d+ new$/);
		expect(await turns(page).evaluate((el) => el.scrollTop)).toBe(top);
		await latest(page).click();
		await expect(latest(page)).toHaveCount(0);
		expect(await fromEnd(page)).toBeLessThanOrEqual(1);
	});

	test("focus that the person puts on a line stops it; focus that Studio puts on an answer's record does not", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		/** Both requests are answered with the keyboard; focus is on the last answer's record, and the turn goes on. */
		const answer = async () => {
			await openShell(page, WIDE);
			for (let i = 0; i < 2; i++) {
				await expect(button(page, "Allow once")).not.toHaveAttribute(
					"aria-disabled",
					{ timeout: 3000 },
				);
				await button(page, "Allow once").focus();
				await page.keyboard.press("Enter");
			}
			await expect(slot(page, "answer-record").last()).toBeFocused();
			await expect(slot(page, "live-line")).toBeVisible();
		};
		const ended = () =>
			expect(slot(page, "live-line")).toHaveCount(0, { timeout: 10_000 });
		await answer();
		await ended();
		await expect(latest(page)).toHaveCount(0);
		expect(await fromEnd(page)).toBeLessThanOrEqual(1);

		await answer();
		// To the line before the record, which is in view: nothing scrolls, and yet it is where the person is now.
		const top = await turns(page).evaluate((el) => el.scrollTop);
		await page.keyboard.press("Shift+Tab");
		const line = turns(page).locator(":focus");
		await expect(line).toBeInViewport({ ratio: 1 });
		expect(await turns(page).evaluate((el) => el.scrollTop)).toBe(top);
		const at = (await boxOf(line)).y;
		await ended();
		await expect(latest(page)).toBeVisible();
		expect(Math.abs((await boxOf(line)).y - at)).toBeLessThanOrEqual(1);
	});

	test("Latest is not there while three lines or fewer of the turns are in view: it would lie on them", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 900, requests: "long" });
		const up = async () => {
			const at = await boxOf(turns(page));
			await page.mouse.move(at.x + 100, at.y + 30);
			await page.mouse.wheel(0, -200);
			await page.waitForTimeout(150);
			return (await boxOf(turns(page))).height;
		};
		const seen = { some: 0, few: 0 };
		for (const height of [1200, 1000, 900, 760]) {
			await page.setViewportSize({ width: 1360, height });
			await drawn(page);
			const high = await up();
			// Three lines of 20 px, with the room above and below them.
			await expect(latest(page), `${high} px of turns`).toHaveCount(
				high < 100 ? 0 : 1,
			);
			seen[high < 100 ? "few" : "some"]++;
		}
		expect(seen.some).toBeGreaterThan(0);
		expect(seen.few).toBeGreaterThan(0);
	});

	for (const theme of THEMES)
		test(`a chip in a message that was sent differs from the bubble it lies in, ${theme}`, async ({
			page,
		}) => {
			await openShell(page, { ...WIDE, agent: "finished", theme });
			const bubble = slot(page, "person-message").last();
			const tone = (at: Locator) =>
				at.evaluate((el) => {
					// The colour as it is drawn, whatever lies under one that lets it through.
					const canvas = document.createElement("canvas");
					canvas.width = canvas.height = 1;
					const on = canvas.getContext("2d") as CanvasRenderingContext2D;
					const under: string[] = [];
					for (let up: Element | null = el; up; up = up.parentElement)
						under.unshift(getComputedStyle(up).backgroundColor);
					for (const colour of under) {
						on.fillStyle = colour;
						on.fillRect(0, 0, 1, 1);
					}
					return [...on.getImageData(0, 0, 1, 1).data].slice(0, 3);
				});
			const chip = bubble.locator("[data-slot=ref-chip]").first();
			const words = chip.locator("xpath=..");
			const [a, b] = [await tone(chip), await tone(words)];
			expect(
				Math.max(...a.map((n, i) => Math.abs(n - b[i]))),
				`${a} on ${b}`,
			).toBeGreaterThanOrEqual(6);
		});

	test("a press on a line of the turns stops it too: what comes then is counted, and the line keeps its place", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 700, agent: "working" });
		expect(await fromEnd(page)).toBeLessThanOrEqual(1);
		const pressed = line(page, 1);
		await pressed.click();
		await expect(pressed).toHaveAttribute("aria-expanded", "true");
		const at = (await boxOf(pressed)).y;
		// The group has opened downwards, and the end is out of sight: that is said before anything has come.
		await expect(latest(page)).toHaveAccessibleName("Latest");
		await page.evaluate(() => window.shellDev?.end("failed"));
		// The command that ran then, and the end of the turn.
		await expect(latest(page)).toHaveAccessibleName("Latest, 2 new");
		await settle(page);
		expect(Math.abs((await boxOf(pressed)).y - at)).toBeLessThanOrEqual(1);
	});

	test("Latest counts what has come since the person went up, and nothing else", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await turns(page).hover();
		await page.mouse.wheel(0, -200);
		await expect(latest(page)).toHaveAccessibleName("Latest");
		await messageField(page).fill("Then label the families");
		await messageField(page).evaluate((el) =>
			el.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			),
		);
		await expect(latest(page)).toHaveAccessibleName("Latest, 1 new");
	});

	test("when the line that is being read goes, because its group folds, the group's line is in view", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 700, agent: "finished" });
		const group = slot(page, "activity-group").nth(1);
		const head = group.getByRole("button").first();
		await head.click();
		await expect(head).toHaveAttribute("aria-expanded", "true");
		await settle(page);
		// Its last row at the top of what is in sight, and its own line above that.
		await turns(page).evaluate((el) => {
			const rows = el
				.querySelectorAll("[data-slot=activity-group]")[1]
				.querySelectorAll("[data-slot=activity-row]");
			el.scrollTop +=
				rows[rows.length - 1].getBoundingClientRect().top -
				el.getBoundingClientRect().top -
				4;
		});
		await settle(page);
		await expect(head).not.toBeInViewport();
		await head.evaluate((el: HTMLElement) => el.click());
		await expect(head).toHaveAttribute("aria-expanded", "false");
		await expect(head).toBeInViewport({ ratio: 1 });
	});

	test("what is being read keeps its place when a line above it opens or folds", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 700, agent: "finished" });
		const log = turns(page);
		// The second turn's first words at the top, with the first turn's group above it.
		const reading = slot(page, "person-message").nth(1);
		await log.evaluate((el) => {
			const second = el.querySelectorAll<HTMLElement>(
				"[data-slot=person-message]",
			)[1];
			el.scrollTop +=
				second.getBoundingClientRect().top -
				el.getBoundingClientRect().top -
				20;
		});
		await expect(latest(page)).toBeVisible();
		const before = (await boxOf(reading)).y;
		const group = slot(page, "activity-group")
			.first()
			.getByRole("button")
			.first();
		for (const open of ["true", "false"]) {
			// Without a pointer or a scroll: the press is the host's, as when a group folds by itself.
			await group.evaluate((el: HTMLElement) => el.click());
			await expect(group).toHaveAttribute("aria-expanded", open);
			await settle(page);
			// A scroll position is a whole number of pixels.
			expect(Math.abs((await boxOf(reading)).y - before)).toBeLessThanOrEqual(
				1,
			);
		}
	});

	test("the turns can be reached and scrolled with the keyboard", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await turns(page).focus();
		await expect(turns(page)).toHaveAccessibleName("Conversation");
		await page.keyboard.press("Home");
		await expect(latest(page)).toBeVisible();
		await expect.poll(() => turns(page).evaluate((el) => el.scrollTop)).toBe(0);
	});

	test("what is being read is there again when a request that took the room of the turns is answered", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 512, agent: "finished" });
		// The last message at the top of what is in sight.
		const reading = slot(page, "person-message").last();
		await turns(page).evaluate((el) => {
			const all = el.querySelectorAll("[data-slot=person-message]");
			el.scrollTop +=
				all[all.length - 1].getBoundingClientRect().top -
				el.getBoundingClientRect().top -
				20;
		});
		await expect(latest(page)).toBeVisible();
		await settle(page);
		const at = (await boxOf(reading)).y;
		await page.evaluate(() => window.shellDev?.ask());
		await expect(slot(page, "request-card")).toBeVisible();
		await expect(turns(page)).toBeHidden();
		// The one answer that needs nothing to be read first, however wide the letters are.
		const deny = button(page, "Deny and stop");
		await expect(deny).not.toHaveAttribute("aria-disabled", { timeout: 3000 });
		await deny.click();
		await expect(turns(page)).toBeVisible();
		await settle(page);
		expect(Math.abs((await boxOf(reading)).y - at)).toBeLessThanOrEqual(1);
	});

	// The browser moves the turns first and sends the event after. Where it scrolls on the page's own thread, as on Linux, what is
	// drawn in between falls into every scroll; here it does on any system.
	for (const [form, heights] of [
		["a high window", [860]],
		["a low one, where all scrolls as one", [450]],
		["one that was made low", [860, 450]],
		["one that was low", [450, 860]],
	] as const)
		test(`a scroll stays where it has got to when the panel draws before the browser tells of it, in ${form}`, async ({
			page,
		}) => {
			/** Scroll, and draw the panel again in the same moment, by a letter in the message; how far that is from where it was put. */
			const putBack = (by: number) =>
				page.evaluate(async (by) => {
					const panel = document.querySelector("[data-slot=conversation]");
					const field = document.querySelector<HTMLTextAreaElement>(
						"[data-region=agent] textarea",
					);
					const el = panel?.hasAttribute("data-one")
						? panel.firstElementChild
						: panel?.querySelector("[role=log]");
					if (!el || !field) throw new Error("no turns");
					const to = el.scrollTop + by;
					el.scrollTop = to;
					Object.getOwnPropertyDescriptor(
						HTMLTextAreaElement.prototype,
						"value",
					)?.set?.call(field, field.value === "a" ? "b" : "a");
					field.dispatchEvent(new Event("input", { bubbles: true }));
					for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
					return Math.round(el.scrollTop - to);
				}, by);
			await openShell(page, {
				width: 1360,
				height: heights[0],
				agent: "finished",
				says: "report",
			});
			// The first letter can change what stands under the message, and with it the height of the turns.
			await messageField(page).fill("a");
			await drawn(page);
			// Away from the end, and so far that a higher window does not reach it again.
			expect(await putBack(-380)).toBe(0);
			await expect(latest(page)).toBeVisible();
			for (const height of heights.slice(1)) {
				await page.setViewportSize({ width: 1360, height });
				await drawn(page);
			}
			// And on, from what is read.
			for (const by of [-30, -40, 50]) expect(await putBack(by)).toBe(0);
		});

	const line = (page: Page, n: number) =>
		slot(page, "activity-group").nth(n).getByRole("button").first();

	test("every group is one line, also with a failure in it, which the line counts; what is asked has none until it is answered", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await expect(line(page, 0)).toHaveText("Read 1 file · 0.2 s");
		await expect(line(page, 0).locator("svg")).toHaveCount(1);
		await expect(line(page, 1)).toHaveText(
			"Read 2 items; ran 1 command, which failed · 1 s",
		);
		await expect(line(page, 1).locator("svg")).toHaveCount(1);
		// What is asked is in the card, and the live line says that it waits: the group comes with the answer.
		await expect(slot(page, "activity-group")).toHaveCount(2);
		for (const n of [0, 1])
			await expect(line(page, n)).toHaveAttribute("aria-expanded", "false");
		await line(page, 1).click();
		await button(page, "Output").click();
		await expect(
			region(page, "agent").getByRole("group", { name: /^Output of python/ }),
		).toContainText("ModuleNotFoundError");
	});

	test("what focus goes to while a group still opens does not slide the rows, which are where they stay", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		const opens = slot(page, "activity-group")
			.nth(1)
			.locator("[data-slot=collapsible-content]")
			.first();
		// The group opens by its line and is held a little way in.
		await line(page, 1).evaluate((el) => {
			(el as HTMLElement).focus();
			(el as HTMLElement).click();
		});
		await expect(opens).toBeVisible();
		await opens.evaluate((el) => {
			for (const run of el.getAnimations()) {
				run.pause();
				run.currentTime = 40;
			}
		});
		const at = () =>
			opens.evaluate((el) => {
				const row = el.querySelector("[data-slot=activity-row]");
				return {
					opening: el.getAnimations().length > 0,
					row:
						(row?.getBoundingClientRect().top ?? 0) -
						el.getBoundingClientRect().top,
				};
			});
		const before = await at();
		expect(before.opening).toBe(true);
		await page.keyboard.press("Tab");
		await expect(button(page, "Output")).toBeFocused();
		expect(await at()).toEqual(before);
		await opens.evaluate((el) => {
			for (const run of el.getAnimations()) run.finish();
		});
		await expect.poll(at).toEqual({ opening: false, row: before.row });
	});

	test("in a turn that ended as Failed the last group with a failure stands open, until the person folds it", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "failed" });
		await expect(
			slot(page, "turn-summary").last().getByRole("heading"),
		).toHaveText("Failed · 07:12");
		// The turn before; one with a failure after which it went on; and the last thing that it did.
		await expect(line(page, 0)).toHaveAttribute("aria-expanded", "false");
		await expect(line(page, 1)).toContainText("which failed");
		await expect(line(page, 1)).toHaveAttribute("aria-expanded", "false");
		await expect(line(page, 2)).toContainText("which failed");
		await expect(line(page, 2)).toHaveAttribute("aria-expanded", "true");
		await line(page, 2).click();
		await expect(line(page, 2)).toHaveAttribute("aria-expanded", "false");
	});

	for (const theme of THEMES)
		test(`the danger tone marks the words that say it and nothing else, ${theme}`, async ({
			page,
		}) => {
			await openShell(page, { ...WIDE, theme, agent: "failed" });
			await page.mouse.move(600, 500);
			const inDanger = (of: Locator) =>
				of.evaluate((group) => {
					const probe = document.createElement("i");
					probe.style.color = "var(--danger)";
					group.append(probe);
					const danger = getComputedStyle(probe).color;
					probe.remove();
					// The words themselves, and not what they stand in.
					const found: string[] = [];
					const walk = document.createTreeWalker(group);
					for (let at = walk.nextNode(); at; at = walk.nextNode()) {
						const el = at instanceof Element ? at : at.parentElement;
						if (!el || getComputedStyle(el).color !== danger) continue;
						if (el.tagName === "svg") found.push("glyph");
						else if (at instanceof Text && at.data.trim()) found.push(at.data);
					}
					return found;
				});
			// What failed on the way is counted in the line in quiet words, and marked in its row.
			expect(await inDanger(slot(page, "activity-group").nth(2))).toEqual([
				"glyph",
				"failed",
			]);
			// What the eye is to find first is that the turn itself failed.
			expect(await inDanger(slot(page, "turn-summary").last())).toEqual([
				"glyph",
			]);
			expect(await inDanger(slot(page, "turn-summary").first())).toEqual([]);
		});

	test("a row that nobody was asked about names the limits of then only where the session has others now", async ({
		page,
	}) => {
		for (const [limits, how] of [
			[undefined, []],
			[
				"none",
				[
					"Not asked: within the limits this session had then (Work in this project)",
				],
			],
		] as const) {
			await openShell(page, { ...WIDE, limits });
			await line(page, 0).click();
			const row = slot(page, "activity-row").first();
			await expect(row).toBeVisible();
			await expect(row.getByText(/^Not asked/)).toHaveText([...how]);
		}
	});
});

test.describe("the first message", () => {
	test("says where it goes and what the agent may do, above the message, until it is sent", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "idle" });
		const notice = slot(page, "first-message-notice");
		await expect(notice).toContainText(
			"What you send, and what the agent reads, goes to OpenAI through your ChatGPT sign-in.",
		);
		const all = notice.getByRole("button", {
			name: "All it can do without asking",
		});
		await expect(all).toHaveAttribute("aria-expanded", "false");
		await all.click();
		await expect(notice).toContainText("Its commands cannot use the network.");
		await button(page, "Which records have no Stem 3?").click();
		await expect(messageField(page)).toBeFocused();
		await expect(messageField(page)).toHaveValue(
			"Which records have no Stem 3?",
		);
		await page.keyboard.press("Enter");
		await expect(notice).toHaveCount(0);
	});

	test("with No limits all that the agent may do stands open", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "idle", limits: "none" });
		const notice = slot(page, "first-message-notice");
		await expect(notice).toContainText(
			"goes to OpenAI through your ChatGPT sign-in. Nothing is confined, and no command asks.",
		);
		await expect(
			notice.getByRole("button", { name: "All it can do without asking" }),
		).toHaveAttribute("aria-expanded", "true");
		await expect(
			notice.getByText("Nothing is confined: the agent's commands can do"),
		).toBeVisible();
	});
});

test.describe("the strip at the canvas's foot", () => {
	const strip = (page: Page) => page.locator("[data-slot=composer-one-row]");

	test("it is the same message as in the panel, says how much is attached, and Show leads to the request's heading", async ({
		page,
	}) => {
		await openShell(page, { width: 720, height: 900 });
		await expect(strip(page)).toContainText("Codex asks to run a command");
		const count = strip(page).getByRole("button", {
			name: "2 attached: Your view, RNA-001 Stem 3. Show them",
			exact: true,
		});
		await expect(count).toHaveText("2 attached");
		await expect(count.locator("svg")).toHaveClass(/paperclip/);
		await strip(page).getByLabel("Message to Agent 1").fill("half a message");
		await strip(page)
			.getByRole("button", { name: "Show", exact: true })
			.click();
		await expect(heading(page)).toBeInViewport();
		await expect(heading(page)).toBeFocused();
		await expect(messageField(page)).toHaveValue("half a message");
		// The count leads to what it counts: beside the message.
		await page.getByRole("button", { name: "Canvas", exact: true }).click();
		await count.click();
		await expect(messageField(page)).toBeFocused();
		await expect(chips(page)).toHaveCount(1);
	});

	test("a selection is told where it is made: the count says that it was added, and nothing changes its height", async ({
		page,
	}) => {
		await openShell(page, { width: 720, height: 900, agent: "finished" });
		const before = await boxOf(strip(page));
		await select(page);
		await expect(strip(page)).toContainText("Added");
		expect(await boxOf(strip(page))).toEqual(before);
		await expect(strip(page)).not.toContainText("Added");
	});

	test("it says where a first message goes, sends, shows what the turn does, and Mod+. stops it", async ({
		page,
	}) => {
		await openShell(page, { width: 720, height: 900, agent: "idle" });
		await expect(strip(page)).not.toContainText("goes to OpenAI");
		await strip(page).getByLabel("Message to Agent 1").focus();
		await expect(strip(page)).toContainText("goes to OpenAI");
		await strip(page).getByLabel("Message to Agent 1").fill("How many?");
		await page.keyboard.press("Enter");
		await expect(strip(page)).not.toContainText("goes to OpenAI");
		await expect(strip(page).locator("[data-slot=live-line]")).toContainText(
			"Running:",
		);
		await page.keyboard.press(`${MOD}+.`);
		await expect(strip(page).locator("[data-slot=live-line]")).toHaveCount(0);
		await expect(strip(page).getByRole("button", { name: "Stop" })).toHaveCount(
			0,
		);
	});

	test("its field grows to three lines and no further", async ({ page }) => {
		await openShell(page, { width: 720, height: 900, agent: "finished" });
		const field = strip(page).getByLabel("Message to Agent 1");
		await field.fill(Array(9).fill("line").join("\n"));
		expect((await boxOf(field)).height).toBe(3 * 21 + 12);
	});
});

for (const theme of THEMES)
	test.describe(`${theme} theme`, () => {
		for (const [name, options, act] of [
			["a request that waits", {}, null],
			["two requests, and the form of Deny…", { requests: 2 }, "Deny…"],
			["the next request", {}, "Allow once"],
			["a turn that has ended", { agent: "finished" }, null],
			["no message yet", { agent: "idle" }, null],
			["No limits", { agent: "working", limits: "none" }, null],
		] as const)
			test(`every word of the panel has 4.5:1 and every mark 3:1 on its ground: ${name}`, async ({
				page,
			}) => {
				await openShell(page, { width: 1360, height: 1000, theme, ...options });
				if (act) await button(page, act).click();
				if (act === "Allow once")
					await expect(button(page, act)).not.toHaveAttribute("aria-disabled", {
						timeout: 3000,
					});
				await settle(page);
				const probes = await probe(region(page, "agent"));
				expect(probes.text.length).toBeGreaterThan(8);
				expect(failures(probes)).toEqual([]);
			});

		test("in forced colours every card, chip and button of the panel keeps an edge", async ({
			page,
		}) => {
			await page.emulateMedia({ forcedColors: "active" });
			for (const agent of ["needs-you", "finished", "idle"] as const) {
				await openShell(page, { width: 1360, height: 1000, theme, agent });
				const bare = await region(page, "agent").evaluate((root) =>
					[
						...root.querySelectorAll<HTMLElement>(
							"[data-slot=composer], [data-slot=request-card], [data-slot=first-message-notice], [data-slot=turn-summary], [data-slot=artifact-card], [data-slot=person-message], [data-slot=ref-chip], [data-slot=view-chip], [data-slot=send], [data-slot=stop], [data-answer], [role=switch] > span",
						),
					]
						.filter((el) => el.checkVisibility())
						// The end of a turn of which there is nothing to tell is a line, and no card.
						.filter((el) => !el.matches("[data-slot=turn-summary][data-line]"))
						.filter((el) => {
							const s = getComputedStyle(el);
							return (
								Number.parseFloat(s.borderTopWidth) < 1 &&
								!(
									s.outlineStyle !== "none" &&
									Number.parseFloat(s.outlineWidth) >= 1
								)
							);
						})
						.map((el) => el.dataset.slot ?? el.dataset.answer ?? "the switch"),
				);
				expect(bare, agent).toEqual([]);
			}
		});
	});

test("the panel's toggle, closed and opened, gives back the message as it was", async ({
	page,
}) => {
	await openShell(page, WIDE);
	await messageField(page).fill("half a message");
	await toggle(page, "agent").click();
	await toggle(page, "agent").click();
	await expect(messageField(page)).toHaveValue("half a message");
});
