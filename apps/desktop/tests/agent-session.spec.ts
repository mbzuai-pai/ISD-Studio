// What the controls of the agent panel do, at /?shell (docs/design/workspace-interaction.md, sections 2 to 4 and 6): the limits
// and the model can be changed, Permissions opens, a message that was held comes back whole, nothing that can be pressed does
// nothing, and what happens is told once to assistive technology. The session is a stand-in; there is no runtime.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { hold } from "./clock";
import {
	DEV,
	goAndPress,
	layoutKey,
	MOD,
	messageField,
	type OpenOptions,
	openShell,
	region,
	settle,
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
const limits = (page: Page) => button(page, /^Limits: /);
const lines = (page: Page) => slot(page, "composer-lines");
const chips = (page: Page) =>
	slot(page, "composer-tray").locator("[data-slot=ref-chip]:visible");
const popover = (page: Page) =>
	page.locator('[data-slot="permission-popover"]');
/** Choose in the menu of the limits. */
async function choose(page: Page, name: string) {
	await limits(page).click();
	await page
		.getByRole("menuitemradio", { name: new RegExp(`^${name}`) })
		.click();
	await expect(page.getByRole("menu")).toHaveCount(0);
}
/** The answers of a request count from a second after they came into view. */
const answer = async (page: Page, name: string) => {
	await expect(button(page, name)).not.toHaveAttribute("aria-disabled");
	await goAndPress(button(page, name));
};
const openPermissions = async (page: Page) => {
	await limits(page).click();
	await page
		.getByRole("menuitem", { name: "Permissions of this session…" })
		.click();
	await expect(popover(page)).toBeVisible();
};
/** What the limits' button says, in the form that is drawn, and whether a word of it is cut. */
const drawnForm = (page: Page) =>
	limits(page).evaluate((el) => {
		const shown = [...el.querySelectorAll<HTMLElement>("[data-form]")].filter(
			(form) => form.getClientRects().length > 0,
		);
		const box = el.getBoundingClientRect();
		return {
			words: shown.map((form) => form.textContent).join(""),
			cut: shown.some((form) => {
				const b = form.getBoundingClientRect();
				return (
					form.scrollWidth > form.clientWidth + 1 || b.right > box.right + 0.5
				);
			}),
		};
	});
/** The page's own menu, for what a session comes to only by itself. */
const pageMenu = async (
	page: Page,
	role: "menuitemradio" | "menuitemcheckbox",
	name: string,
) => {
	await page.getByRole("button", { name: /^Project Stand-in/ }).click();
	await page.getByRole(role, { name, exact: true }).click();
	await expect(page.getByRole("menu")).toHaveCount(0);
};
/** A message that is held, with the chip that was selected. */
async function holdOne(page: Page, text = "Then label the families") {
	await messageField(page).fill(text);
	await messageField(page).press("Enter");
	await expect(slot(page, "person-message").last()).toContainText("Held");
}

test.describe("the limits and the model", () => {
	test("while no turn runs a choice applies at once, and nothing has to be said about it", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await choose(page, "Read only");
		await expect(limits(page)).toHaveAccessibleName("Limits: Read only");
		await expect(lines(page)).toHaveCount(0);
	});

	test("during a turn it applies from the next one, and the composer says so until then", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await choose(page, "Read only");
		// A turn that stands still: one that a message begins is over after a few seconds.
		await pageMenu(page, "menuitemradio", "Agent working");
		await choose(page, "Work in this project");
		await expect(limits(page)).toHaveAccessibleName("Limits: Read only");
		await expect(lines(page)).toHaveText(
			"From the next turn: Work in this project",
		);
		// More than the turn has: nothing is gained by stopping it.
		await expect(lines(page).getByRole("button")).toHaveCount(0);
		// The tick stands at what is in force now, and the other one says from when it counts.
		await limits(page).click();
		const entry = (name: RegExp) => page.getByRole("menuitemradio", { name });
		await expect(entry(/^Read only/)).toBeChecked();
		await expect(entry(/^Work in this project/)).not.toBeChecked();
		await expect(entry(/^Work in this project/)).toContainText(
			"From the next turn",
		);
		await expect(entry(/^Read only/)).not.toContainText("From the next turn");
		await page.keyboard.press("Escape");
		await button(page, "Model: gpt-5.5, Codex").click();
		await page.getByRole("menuitemradio", { name: "gpt-5.5-mini" }).click();
		await expect(lines(page)).toHaveText(
			"From the next turn: Work in this project, gpt-5.5-mini",
		);
		// What the running turn has is no change.
		await choose(page, "Read only");
		await expect(lines(page)).toHaveText("From the next turn: gpt-5.5-mini");
		await choose(page, "Work in this project");
		await button(page, "Stop").click();
		await expect(limits(page)).toHaveAccessibleName(
			"Limits: Work in this project",
		);
		await expect(button(page, "Model: gpt-5.5-mini, Codex")).toBeVisible();
		await expect(lines(page)).toHaveCount(0);
	});

	test("Permissions has what holds now, and then what comes with the next turn", async ({
		page,
	}) => {
		const openList = async () => {
			await limits(page).click();
			await page
				.getByRole("menuitem", { name: "Permissions of this session…" })
				.click();
			return page.locator("[data-slot=permission-popover]");
		};
		await openShell(page, { ...WIDE, agent: "working" });
		const coming = page.locator("[data-slot=limits-next]");
		await openList();
		await expect(coming).toHaveCount(0);
		await page.keyboard.press("Escape");
		await choose(page, "Read only");
		await expect(lines(page)).toContainText("From the next turn: Read only");
		const list = await openList();
		await expect(
			list.getByRole("heading", {
				name: "Limits: Work in this project",
			}),
		).toBeVisible();
		await expect(coming).toHaveText("From the next turn: Read only");
		// Under the words for what holds now, and before the exceptions.
		const [now, next, exceptions] = await Promise.all(
			[
				list.getByText(/^The agent reads, writes and runs commands/),
				coming,
				list.getByRole("heading", { name: "Exceptions of this session" }),
			].map(async (at) => (await at.boundingBox())?.y ?? Number.NaN),
		);
		expect(now).toBeLessThan(next);
		expect(next).toBeLessThan(exceptions);
		await page.keyboard.press("Escape");
		// The model is no permission.
		await choose(page, "Work in this project");
		await button(page, "Model: gpt-5.5, Codex").click();
		await page.getByRole("menuitemradio", { name: "gpt-5.5-mini" }).click();
		await openList();
		await expect(coming).toHaveCount(0);
	});

	test("where the new ones are stricter it offers to stop the turn and apply them now", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "working" });
		await choose(page, "Ask first");
		await expect(limits(page)).toHaveAccessibleName(
			"Limits: Work in this project",
		);
		await expect(lines(page)).toContainText("From the next turn: Ask first");
		await button(page, "Stop the turn and apply now").click();
		await expect(slot(page, "turn-summary").last()).toContainText(
			"Stopped by you",
		);
		await expect(limits(page)).toHaveAccessibleName("Limits: Ask first");
		await expect(lines(page)).toHaveCount(0);
	});

	test("No limits cannot be chosen, by a press or by a key, and says why", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await limits(page).click();
		const none = page.getByRole("menuitemradio", { name: /^No limits/ });
		await expect(none).toHaveAttribute("aria-disabled", "true");
		await expect(none).toContainText("Not yet tested with Codex");
		await none.click({ force: true });
		await page.keyboard.press("Enter");
		await page.keyboard.press("Escape");
		await expect(limits(page)).toHaveAccessibleName(
			"Limits: Work in this project",
		);
	});

	test("No limits and back ends what was allowed for the session", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Allow for this session");
		await expect(slot(page, "request-card")).toContainText("embed");
		await pageMenu(page, "menuitemcheckbox", "No limits");
		await pageMenu(page, "menuitemcheckbox", "No limits");
		await openPermissions(page);
		await expect(
			popover(page).getByRole("button", { name: /^Revoke/ }),
		).toHaveCount(0);
	});

	test("No limits can be left, and the title row says so no more", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished", limits: "none" });
		await expect(page.locator('[data-slot="no-limits"]')).toBeVisible();
		await choose(page, "Work in this project");
		await expect(limits(page)).toHaveAccessibleName(
			"Limits: Work in this project",
		);
		await expect(page.locator('[data-slot="no-limits"]')).toHaveCount(0);
	});

	test("the menu says whose limits they are, and what has nothing behind it is a line and no entry", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Allow for this session");
		await limits(page).click();
		const menu = page.getByRole("menu");
		await expect(menu.getByText("Limits of this session")).toBeVisible();
		await expect(menu).toContainText("Network: off, except 1 command");
		await expect(menu).toContainText("A change applies from the next turn.");
		await expect(menu.getByRole("menuitemradio")).toHaveCount(4);
		await expect(menu.getByRole("menuitem")).toHaveText([
			"Permissions of this session…1 exception",
		]);
		// What only tells is not lost for a screen reader, which goes from entry to entry.
		await expect(menu).toHaveAccessibleDescription(
			/A change applies from the next turn\. The command that waits is yours to decide either way\. Network: off, except 1 command/,
		);
	});

	test("its four facts are one block, and no four rows in the rhythm of the entries", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await limits(page).click();
		const facts = page.getByRole("menu").locator("[data-slot=menu-note]");
		await expect(facts).toHaveText([
			"Commands can read files outside the project.",
			"Your own Codex settings can let the agent do more without asking.",
			"A change applies from the next turn.",
			"The command that waits is yours to decide either way.",
			/^Network: off/,
		]);
		await settle(page);
		const at = await facts.evaluateAll((all) =>
			all.map((el) => {
				const { top, bottom } = el.getBoundingClientRect();
				const { fontSize, lineHeight } = getComputedStyle(el);
				const block = el.parentElement?.getBoundingClientRect();
				return {
					top,
					bottom,
					type: `${fontSize}/${lineHeight}`,
					block: [block?.top ?? 0, block?.bottom ?? 0],
				};
			}),
		);
		for (const { type } of at) expect(type).toBe("12px/16px");
		for (const i of [1, 2, 3])
			expect(at[i].top - at[i - 1].bottom).toBeCloseTo(4, 1);
		expect(at[0].top - at[0].block[0]).toBeCloseTo(8, 1);
		expect(at[3].block[1] - at[3].bottom).toBeCloseTo(8, 1);
		expect(at[3].block).toEqual(at[0].block);
	});
});

test.describe("Permissions of this session", () => {
	test("opens with focus on its heading, and says what is allowed without asking", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await limits(page).focus();
		await page.keyboard.press("Enter");
		await expect(
			page.getByRole("menuitemradio", { name: /^Work in this project/ }),
		).toBeFocused();
		await page.keyboard.press("End");
		await expect(
			page.getByRole("menuitem", { name: "Permissions of this session…" }),
		).toBeFocused();
		await page.keyboard.press("Enter");
		const heading = popover(page).getByRole("heading", {
			name: "Permissions of this session",
		});
		await expect(heading).toBeFocused();
		await expect(popover(page)).toContainText(
			"The agent reads, writes and runs commands inside the project folder without asking;",
		);
		await expect(popover(page)).toContainText(
			"Its commands cannot use the network.",
		);
		await expect(
			popover(page).getByRole("button", { name: /^Revoke/ }),
		).toHaveCount(0);
		await page.keyboard.press("Escape");
		await expect(popover(page)).toHaveCount(0);
		await expect(limits(page)).toBeFocused();
	});

	test("lists each approval with its command, what it covers and when it was given, and Revoke takes it away", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Allow for this session");
		await expect(slot(page, "request-card")).toContainText("embed");
		await answer(page, "Allow for this session");
		await openPermissions(page);
		const revoke = popover(page).getByRole("button", { name: /^Revoke/ });
		await expect(revoke).toHaveCount(2);
		await expect(popover(page)).toContainText("pip install umap-learn==0.5.7");
		await expect(popover(page)).toContainText(
			"Exactly this command, started in the project folder, each time without this session's limits, until you close the session or quit Studio.",
		);
		await expect(popover(page)).toContainText(/\d\d:\d\d/);
		await expect(popover(page)).toContainText(
			"An allowed command can do more than it says. Read it before you allow it.",
		);
		await revoke.first().focus();
		await page.keyboard.press("Enter");
		// The next one has focus, and after the last the heading.
		await expect(revoke).toHaveCount(1);
		await expect(revoke).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(revoke).toHaveCount(0);
		await expect(
			popover(page).getByRole("heading", { level: 2 }),
		).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(limits(page)).toHaveAccessibleName(
			"Limits: Work in this project",
		);
	});

	test("goes when a key closes the panel under it, and focus is in the canvas then", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await openPermissions(page);
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(region(page, "agent")).toBeHidden();
		await expect(popover(page)).toHaveCount(0);
		await expect(region(page, "canvas")).toBeFocused();
		// Whoever was in it was in the panel, and has their place there back.
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(limits(page)).toBeFocused();
		await expect(popover(page)).toHaveCount(0);
	});

	test("stays when the panel takes another form, at the control that stands there then", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 900 });
		await openPermissions(page);
		await page.setViewportSize({ width: 960, height: 560 });
		await expect(limits(page)).toBeHidden();
		await expect(popover(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(popover(page)).toHaveCount(0);
		await expect(button(page, "Attach, model and limits")).toBeFocused();
	});

	test("holds the switch of the view, which is the one in the tray", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await openPermissions(page);
		const view = popover(page).getByRole("switch", {
			name: "Agent sees your view",
		});
		await expect(view).toBeChecked();
		await view.click();
		await expect(view).not.toBeChecked();
		await expect(slot(page, "view-chip")).toHaveText("Your view · off");
	});
});

test.describe("the limits, an approval and a change for the next turn", () => {
	/** Whether an approval that was given under Work in this project counts, and what the network line of the menu says without one. */
	const SESSIONS = {
		"Read only": { counts: false, network: "Network: off" },
		"Ask first": { counts: false, network: "Network: off" },
		"Work in this project": { counts: true, network: "Network: off" },
		"No limits": { counts: false, network: "Network: on" },
	} as const;
	const card = (page: Page) => slot(page, "request-card");
	/** A session under these limits, in a turn that stands still. Where the limits let one ask, a request waits. */
	const under = async (
		page: Page,
		label: keyof typeof SESSIONS,
		approved: boolean,
	) => {
		await openShell(page, WIDE);
		if (approved) {
			await answer(page, "Allow for this session");
			await expect(slot(page, "answer-record")).toHaveCount(1);
		}
		await button(page, "Stop").click();
		if (label === "No limits")
			await pageMenu(page, "menuitemcheckbox", "No limits");
		else if (label !== "Work in this project") await choose(page, label);
		await pageMenu(
			page,
			"menuitemradio",
			label === "Read only" ? "Agent working" : "Agent needs you",
		);
		await expect(button(page, "Stop")).toBeVisible();
	};

	for (const label of Object.keys(SESSIONS) as (keyof typeof SESSIONS)[])
		for (const approved of [false, true])
			for (const next of [
				null,
				label === "Ask first" || label === "No limits"
					? "Work in this project"
					: "Ask first",
			])
				test(`${label}, ${approved ? "one" : "no"} approval, ${next ? `${next} from the next turn` : "no change"}: the button, the menu, Permissions and the card say the same`, async ({
					page,
				}) => {
					await under(page, label, approved);
					if (next) await choose(page, next);
					const { counts, network } = SESSIONS[label];
					const n = approved && counts;

					// The button, and the title row for what has to be in sight always.
					await expect(limits(page)).toHaveAccessibleName(
						`Limits: ${label}${n ? " · 1 exception" : ""}`,
					);
					await expect(page.locator("[data-slot=no-limits]")).toHaveCount(
						label === "No limits" ? 1 : 0,
					);
					await expect(lines(page)).toHaveCount(next ? 1 : 0);
					if (next)
						await expect(lines(page).getByRole("listitem")).toHaveText([
							new RegExp(`^From the next turn: ${next}`),
							...(approved && (n || label === "No limits")
								? [
										"With the next turn, what you allowed for this session ends and does not come back.",
									]
								: []),
						]);

					// The menu: one tick, at what is in force, and what is chosen for later says so at its own row.
					await limits(page).click();
					const menu = page.getByRole("menu");
					const entries = menu.getByRole("menuitemradio");
					const chosen = entries.filter({ hasText: "From the next turn" });
					await expect(
						entries.and(page.locator("[aria-checked=true]")),
					).toHaveText(new RegExp(`^${label}`));
					await expect(chosen).toHaveCount(next ? 1 : 0);
					if (next) await expect(chosen).toHaveText(new RegExp(`^${next}`));
					await expect(
						menu.getByText(`${network}${n ? ", except 1 command" : ""}`, {
							exact: true,
						}),
					).toBeVisible();
					await expect(
						menu.getByText("that waits is yours to decide either way."),
					).toHaveCount(label === "Read only" ? 0 : 1);

					// Permissions.
					await menu
						.getByRole("menuitem", { name: "Permissions of this session…" })
						.click();
					const list = popover(page);
					await expect(
						list.getByRole("heading", { name: /^Limits: / }),
					).toHaveText(`Limits: ${label}`);
					const says = {
						on: list.getByText("cannot use the network, except the one below"),
						off: list.getByText("Its commands cannot use the network."),
					};
					await expect(says.on).toHaveCount(n ? 1 : 0);
					await expect(says.off).toHaveCount(
						n || label === "No limits" ? 0 : 1,
					);
					// Tighter limits ended it, or will with the next turn.
					const ended = label === "Read only" || label === "Ask first";
					// What ends with the next turn does not last until the session is closed.
					if (approved)
						await expect(list).toContainText(
							ended
								? "It covered exactly this command, started in the project folder."
								: next
									? "each time without this session's limits."
									: "until you close the session or quit Studio.",
						);
					await expect(
						list.getByRole("button", {
							name: `${ended ? "Remove from the list" : "Revoke"}: pip install umap-learn==0.5.7`,
						}),
					).toHaveCount(approved ? 1 : 0);
					await expect(list.locator("[data-slot=approval-mark]")).toHaveText(
						!approved || (!ended && !next)
							? []
							: [
									ended
										? `Not in force since you chose ${label}. It does not come back.`
										: `Ends with the next turn, as you chose ${next}, and does not come back. To keep it, choose ${label} again.`,
								],
					);
					await page.keyboard.press("Escape");

					// The card, where these limits let one ask.
					await expect(card(page)).toHaveCount(label === "Read only" ? 0 : 1);
					if (label === "No limits") {
						await expect(card(page).getByRole("heading")).toHaveText(
							"Studio asks before Agent 1 replaces your v1 of Figure-2",
						);
						await expect(card(page)).not.toContainText("without the limits");
						await expect(card(page)).not.toContainText("use the network");
					} else if (label !== "Read only")
						await expect(card(page)).toContainText(
							"no limits for this one command. It can then change any file and use the network.",
						);
				});

	test("tighter limits end an approval for good with the turn that has them first, and until then choosing the others keeps it", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await openShell(page, WIDE);
		await answer(page, "Allow for this session");
		await button(page, "Stop").click();
		const ends = lines(page).getByText(
			"With the next turn, what you allowed for this session ends and does not come back.",
		);
		const kept = "Limits: Work in this project · 1 exception";
		await expect(limits(page)).toHaveAccessibleName(kept);
		await expect(ends).toHaveCount(0);
		await choose(page, "Read only");
		await expect(limits(page)).toHaveAccessibleName("Limits: Read only");
		await expect(ends).toBeVisible();
		// The record of the answer does not say that it goes on for longer.
		const record = slot(page, "answer-record").first();
		await record.getByRole("button").first().click();
		await expect(record).toContainText("Exactly this command");
		await expect(record).not.toContainText("until you close the session");
		await choose(page, "Work in this project");
		await expect(record).toContainText("until you close the session");
		await expect(limits(page)).toHaveAccessibleName(kept);
		await expect(ends).toHaveCount(0);

		await choose(page, "Read only");
		const goOn = async () => {
			await messageField(page).fill("Try again");
			await messageField(page).press("Enter");
		};
		await goOn();
		await expect(ends).toHaveCount(0);
		await expect(slot(page, "turn-note")).toHaveText(
			"What you allowed for this session has ended, as you chose Read only. It does not come back.",
		);
		await expect(slot(page, "turn-summary").last()).toContainText("Done", {
			timeout: 10_000,
		});
		// Nothing asked, and what had been approved did not run.
		await expect(slot(page, "request-card")).toHaveCount(0);
		await expect(slot(page, "activity-group").last()).toContainText("1 failed");
		await expect(slot(page, "turn-summary").last()).toContainText(
			"This turn changed nothing",
		);

		await choose(page, "Work in this project");
		await expect(limits(page)).toHaveAccessibleName(
			"Limits: Work in this project",
		);
		await goOn();
		// It is asked about again, and told once.
		await expect(slot(page, "request-card")).toContainText(
			"pip install umap-learn==0.5.7",
			{ timeout: 12_000 },
		);
		await expect(slot(page, "turn-note")).toHaveCount(1);
		await openPermissions(page);
		await expect(popover(page).locator("[data-slot=approval-mark]")).toHaveText(
			["Not in force since you chose Read only. It does not come back."],
		);
		await expect(popover(page)).toContainText(
			"It covered exactly this command, started in the project folder.",
		);
		// There is nothing to take back: it goes off the list, and no line says that the person took anything back.
		const records = await slot(page, "answer-record").count();
		await popover(page)
			.getByRole("button", { name: /^Remove from the list/ })
			.waitFor();
		// The record of the answer offers nothing to take back either.
		await page.keyboard.press("Escape");
		const allowed = slot(page, "answer-record").first();
		await allowed.getByRole("button").first().click();
		await expect(allowed).toContainText("Runs in");
		await expect(allowed.getByRole("button", { name: /^Revoke/ })).toHaveCount(
			0,
		);
		await openPermissions(page);
		await popover(page)
			.getByRole("button", { name: /^Remove from the list/ })
			.click();
		await expect(popover(page)).toContainText("Nothing. What you allow");
		await expect(slot(page, "answer-record")).toHaveCount(records);
	});

	test("what tighter limits end is told to assistive technology with the choice, and at the message", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Allow for this session");
		await choose(page, "Ask first");
		const ends =
			"With the next turn, what you allowed for this session ends and does not come back.";
		await expect(
			page
				.locator("[aria-live], [role=status]")
				.filter({ hasText: `From the next turn: Ask first. ${ends}` }),
		).not.toHaveCount(0);
		await expect(messageField(page)).toHaveAccessibleDescription(
			new RegExp(ends),
		);
	});

	test("tighter limits end them too where a held message begins the turn", async ({
		page,
	}) => {
		test.setTimeout(90_000);
		await openShell(page, { ...WIDE, agent: "finished" });
		await choose(page, "Ask first");
		await messageField(page).fill("Draw it");
		await messageField(page).press("Enter");
		await expect(slot(page, "request-card")).toBeVisible({ timeout: 12_000 });
		await answer(page, "Allow for this session");
		await answer(page, "Allow for this session");
		await expect(slot(page, "turn-summary")).toHaveCount(3, {
			timeout: 15_000,
		});
		// Wider ones for a turn, and tighter ones chosen while it runs, with a message that waits for its end.
		await choose(page, "Work in this project");
		await messageField(page).fill("Again");
		await messageField(page).press("Enter");
		await choose(page, "Ask first");
		await messageField(page).fill("And once more");
		await messageField(page).press("Enter");
		await expect(lines(page)).toContainText(
			"With the next turn, what you allowed for this session ends and does not come back.",
		);
		await expect(slot(page, "turn-note")).toHaveText(
			"What you allowed for this session has ended, as you chose Ask first. It does not come back.",
			{ timeout: 25_000 },
		);
		await expect(limits(page)).toHaveAccessibleName("Limits: Ask first");
		await expect(slot(page, "request-card")).toBeVisible({ timeout: 12_000 });
	});

	test("the card says how long an approval will hold where tighter limits are chosen", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		const card = slot(page, "request-card");
		await expect(card).toContainText("until you close the session");
		await choose(page, "Ask first");
		await expect(card).toContainText(
			"“For this session”: exactly this command, each time without limits, even if a script that it runs has changed, until the next turn, as you chose Ask first for it.",
		);
		await expect(card).not.toContainText("until you close");
	});

	test("a command that is approved for the session runs in the next turn without a question", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await openShell(page, WIDE);
		await answer(page, "Allow for this session");
		await button(page, "Stop").click();
		await messageField(page).fill("Try again");
		await messageField(page).press("Enter");
		// It is not asked about; the next one is.
		await expect(slot(page, "request-card")).toContainText("embed.py", {
			timeout: 12_000,
		});
		const ran = slot(page, "activity-group").last();
		await ran.getByRole("button").first().click();
		await expect(ran).toContainText("pip install umap-learn==0.5.7");
		await expect(ran).toContainText("Allowed by your session approval");
		await expect(ran).toContainText("Ran without this session's limits");
	});

	test("Revoke leaves a line in the turns that names the command", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Allow for this session");
		await openPermissions(page);
		await popover(page)
			.getByRole("button", { name: /^Revoke/ })
			.click();
		await expect(slot(page, "answer-record").last()).toHaveText(
			/^You revoked your approval ofpip install umap-learn==0\.5\.7· \d\d:\d\d$/,
		);
		await expect(slot(page, "answer-record").last()).toHaveAccessibleName(
			/^You revoked your approval of pip install umap-learn==0\.5\.7 · \d\d:\d\d$/,
		);
		await expect(
			popover(page).getByRole("heading", { level: 2 }),
		).toBeFocused();
	});

	test("a change that is made while the last answer runs still counts for the next turn", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Allow once");
		await expect(slot(page, "request-card")).toContainText("embed.py");
		await answer(page, "Allow once");
		await choose(page, "Ask first");
		await expect(slot(page, "turn-summary").last()).toContainText("Done", {
			timeout: 10_000,
		});
		await expect(limits(page)).toHaveAccessibleName("Limits: Ask first");
		await expect(lines(page)).toHaveCount(0);
	});
});

test.describe("the button of the limits", () => {
	test("the limits are always named, with how many exceptions there are: the word gives way, and then the model's name", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		const forms = new Set<string>();
		for (const agentWidth of [340, 380, 400, 440, 480, 560]) {
			await openShell(page, {
				...WIDE,
				stored: { [layoutKey("alpha")]: { version: 1, agentWidth } },
			});
			await answer(page, "Allow for this session");
			await expect(limits(page)).toHaveAccessibleName(
				"Limits: Work in this project · 1 exception",
			);
			await settle(page);
			const { words, cut } = await drawnForm(page);
			expect(cut, `${agentWidth} px: ${words}`).toBe(false);
			const model = await button(page, "Model: gpt-5.5, Codex").count();
			forms.add(`${words}${model ? ", gpt-5.5" : ""}`);
			// Where the model has left the row the menu of "+" has it.
			await expect(
				button(page, model ? "Attach" : "Attach, model and limits"),
			).toBeVisible();
			await expect(limits(page)).toHaveAccessibleDescription(
				"Work in this project. 1 command may run without these limits.",
			);
			await limits(page).hover();
			await expect(page.locator("[data-slot=tooltip-content]")).toHaveText(
				/^Work in this project\. 1 command may run without these limits\./,
			);
			await page.mouse.move(600, 400);
		}
		// From the narrowest panel to the widest, and in this order.
		expect([...forms]).toEqual([
			"Work in this project +1",
			"Work in this project +1, gpt-5.5",
			"Work in this project · 1 exception, gpt-5.5",
		]);
	});

	test("the button of the limits keeps the sign of its menu where the model's gives way, and that one is back when Stop has gone", async ({
		page,
	}) => {
		const signs = (name: string | RegExp) =>
			button(page, name).locator("svg.lucide-chevron-down");
		await page.clock.install();
		// Wide enough for both signs in every system's letters: at the width that the panel opens with, 3 px decide.
		await openShell(page, {
			...WIDE,
			requests: "address",
			stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 460 } },
		});
		await answer(page, "Allow for this session");
		await expect(button(page, "Stop")).toBeVisible();
		// The turn goes no further, however long the rest takes.
		await hold(page);
		await expect(signs(/^Model:/)).toBeVisible();
		await expect(signs(/^Limits:/)).toBeVisible();
		// Room is taken away, a little at a time, until there is too little for both signs.
		await expect(async () => {
			await signs(/^Model:/).evaluate((sign) => {
				if (sign.getClientRects().length === 0) return;
				const model = sign.closest("button") as HTMLElement;
				const row = model.parentElement as HTMLElement;
				const named = row.querySelector("[data-slot=preset]") as HTMLElement;
				const room =
					model.getBoundingClientRect().left -
					named.getBoundingClientRect().right;
				row.style.maxWidth = `${row.offsetWidth - Math.max(4, room)}px`;
			});
			await expect(signs(/^Model:/)).toBeHidden({ timeout: 100 });
		}).toPass({ intervals: [20] });
		await expect(button(page, "Stop")).toBeVisible();
		await expect(signs(/^Limits:/)).toBeVisible();
		await page.clock.runFor(10_000);
		await expect(button(page, "Stop")).toHaveCount(0);
		await expect(signs(/^Limits:/)).toBeVisible();
		await expect(signs(/^Model:/)).toBeVisible();
	});

	test("the name stands there without an exception too, at the narrowest panel, and needs no tooltip", async ({
		page,
	}) => {
		await openShell(page, {
			...WIDE,
			agent: "working",
			stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 340 } },
		});
		expect(await drawnForm(page)).toEqual({
			words: "Work in this project",
			cut: false,
		});
		await limits(page).hover();
		await page.waitForTimeout(900);
		await expect(page.locator("[data-slot=tooltip-content]")).toHaveCount(0);
		await button(page, "Attach, model and limits").click();
		await expect(
			page.getByRole("menuitemradio", { name: "gpt-5.5", exact: true }),
		).toBeChecked();
	});

	test("the name shows whole at the width the panel opens with, also while a turn runs", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "working" });
		await expect(button(page, "Stop")).toBeVisible();
		expect(await drawnForm(page)).toEqual({
			words: "Work in this project",
			cut: false,
		});
	});
});

test.describe("a message that was held", () => {
	const ways: [string, string, (page: Page) => Promise<void>][] = [
		[
			"Stop",
			"Not sent: the turn was stopped",
			(page) => button(page, "Stop").click(),
		],
		[
			"Mod+.",
			"Not sent: the turn was stopped",
			async (page) => {
				await messageField(page).focus();
				await page.keyboard.press(`${MOD}+.`);
			},
		],
		[
			"Deny and stop",
			"Not sent: the turn was stopped",
			(page) => answer(page, "Deny and stop"),
		],
		[
			"a failure",
			"Not sent: the turn failed",
			(page) => page.evaluate(() => window.shellDev?.end("failed")),
		],
		[
			"an interruption",
			"Not sent: the turn was interrupted",
			(page) => page.evaluate(() => window.shellDev?.end("interrupted")),
		],
	];
	for (const [name, why, ends] of ways)
		test(`comes back whole after ${name}: its words before what is written now, its chips, and why`, async ({
			page,
		}) => {
			await openShell(page, WIDE);
			await holdOne(page);
			await expect(chips(page)).toHaveCount(0);
			await messageField(page).fill("and the loops");
			await ends(page);
			await expect(messageField(page)).toHaveValue(
				"Then label the families\nand the loops",
			);
			await expect(chips(page)).toHaveText(["RNA-001 Stem 3"]);
			await expect(lines(page)).toHaveText(why);
			await expect(slot(page, "person-message").last()).not.toContainText(
				"Held",
			);
			// It goes when the draft goes.
			await messageField(page).fill("");
			await expect(lines(page)).toHaveCount(0);
		});

	test("what was only selected meanwhile is not part of it: it is offered", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await holdOne(page);
		await page
			.getByRole("button", { name: "Stand-in selection control" })
			.click();
		await expect(chips(page)).toHaveText(["RNA-001:12"]);
		await button(page, "Stop").click();
		await expect(chips(page)).toHaveText(["RNA-001 Stem 3"]);
		await expect(slot(page, "offer").last()).toHaveAccessibleName(/RNA-001:12/);
	});

	test("Edit takes it back with its chips, and nothing it has already is offered", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await holdOne(page);
		await expect(slot(page, "offer")).toHaveText(["RNA-001 Stem 3"]);
		await button(page, "Edit").click();
		await expect(messageField(page)).toHaveValue("Then label the families");
		await expect(messageField(page)).toBeFocused();
		await expect(chips(page)).toHaveText(["RNA-001 Stem 3"]);
		await expect(slot(page, "offer")).toHaveCount(0);
	});

	test("says when it is sent, and after Withdraw it can be put back", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await holdOne(page);
		const held = slot(page, "person-message").last();
		await expect(held).toContainText("Held · sent when the agent is done");
		await button(page, "Withdraw").click();
		await expect(messageField(page)).toBeFocused();
		await expect(slot(page, "withdrawn-message")).toContainText(
			"Message withdrawn",
		);
		await button(page, "Put back").click();
		await expect(slot(page, "withdrawn-message")).toHaveCount(0);
		await expect(held).toContainText("Then label the families");
		await expect(held.locator("[data-slot=ref-chip]")).toHaveText([
			"RNA-001 Stem 3",
		]);
	});
});

test("a chip that was taken out is offered again, by its name, and comes back once", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, agent: "finished" });
	await messageField(page).fill("Is it conserved?");
	await button(page, "Remove RNA-001 Stem 3 from the message").click();
	await expect(chips(page)).toHaveCount(0);
	const offer = slot(page, "offer");
	await expect(offer).toHaveText(["RNA-001 Stem 3"]);
	await expect(offer).toHaveAccessibleName("Add RNA-001 Stem 3 again");
	await expect(offer.locator("svg")).toHaveClass(/plus/);
	await offer.click();
	await expect(chips(page)).toHaveText(["RNA-001 Stem 3"]);
	await expect(offer).toHaveCount(0);
});

test("nothing speaks of @ until the list behind it is there", async ({
	page,
}) => {
	for (const agent of ["idle", "finished", "working"] as const) {
		await openShell(page, { ...WIDE, agent });
		await expect(region(page, "agent")).not.toContainText("@");
		await expect(messageField(page)).toHaveAttribute("placeholder", /^[^@]+$/);
	}
});

test.describe("nothing that can be pressed does nothing", () => {
	/** All that a press could change, without the clocks, tooltips and what follows the pointer or focus. */
	const state = (page: Page) =>
		page.evaluate(() => {
			const seen = (el: Element) => el.checkVisibility();
			const words = [
				...document.querySelectorAll(
					'[data-shell], [role="menu"], [role="dialog"], [data-slot="peek-card"], [data-sonner-toast]',
				),
			]
				.filter(seen)
				.map((el) => (el.textContent ?? "").replace(/\b\d+:\d\d\b/g, "clock"));
			const states = [
				...document.querySelectorAll(
					"[aria-expanded],[aria-checked],[aria-pressed],[aria-selected],[data-main]",
				),
			]
				.filter(seen)
				.map((el) =>
					["expanded", "checked", "pressed", "selected"]
						.map((name) => el.getAttribute(`aria-${name}`))
						.join(),
				);
			return JSON.stringify([
				words,
				states,
				[...document.querySelectorAll("textarea")].map((el) => el.value),
				[...document.querySelectorAll('[role="log"]')].map((el) =>
					Math.round(el.scrollTop),
				),
				document.body.dataset.standInAction,
				// Where the press leads, if that is all it does. A button that keeps the focus of its press leads nowhere.
				document.activeElement?.closest("body, button, [role=menuitem]")
					?.tagName === "BUTTON" || document.activeElement === document.body
					? ""
					: document.activeElement?.outerHTML.slice(0, 80),
			]);
		});
	const CONTROLS =
		"button, a[href], summary, [role=switch], [role=tab], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox]";
	/**
	 * Every control in `root` that is in sight and can be pressed, by its name without its numbers; the second of a name is "… (2)".
	 * What is chosen in a menu already can only stay so.
	 */
	const controls = (root: Locator) =>
		root.locator(CONTROLS).evaluateAll((all) => {
			const seen = new Map<string, number>();
			return all.flatMap((el, at) => {
				if (
					!el.checkVisibility() ||
					el.getAttribute("aria-disabled") === "true" ||
					(el as HTMLButtonElement).disabled ||
					(el.getAttribute("role") === "menuitemradio" &&
						el.getAttribute("aria-checked") === "true")
				)
					return [];
				const name = (
					el.getAttribute("aria-label") ??
					el.textContent?.trim() ??
					""
				).replace(/\d+/g, "n");
				const nth = (seen.get(name) ?? 0) + 1;
				seen.set(name, nth);
				return [{ at, name: nth > 1 ? `${name} (${nth})` : name }];
			});
		});
	const open = async (page: Page, agent: OpenOptions["agent"]) => {
		await openShell(page, { ...WIDE, agent });
		if (agent === "needs-you")
			await expect(button(page, "Allow once")).not.toHaveAttribute(
				"aria-disabled",
			);
		if (agent === "working") {
			await holdOne(page);
			await choose(page, "Ask first");
		}
	};
	for (const agent of [
		"needs-you",
		"working",
		"finished",
		"failed",
		"idle",
	] as const)
		test(`in the panel and in each of its menus: ${agent}`, async ({
			page,
		}) => {
			test.setTimeout(180_000);
			const panel = region(page, "agent");
			const menu = page.getByRole("menu").first();
			const idle: string[] = [];
			/** Press it, and see whether anything has changed. */
			const press = async (root: Locator, at: number, name: string) => {
				// Focus stands on no control, so that a press that only moves it is seen; and the same toast counts again.
				await page.evaluate(() => {
					const at = document.activeElement;
					if (!at?.closest('[role="menu"]')) (at as HTMLElement)?.blur();
					document.body.dataset.standInAction = "";
				});
				const before = await state(page);
				await root.locator(CONTROLS).nth(at).click({ timeout: 5000 });
				await expect
					.poll(() => state(page), { timeout: 1500, intervals: [30, 100] })
					.not.toBe(before)
					.catch(() => idle.push(name));
			};
			/** Open the menu of this button. Another button may have come before it since: it is found by its name. */
			const openMenu = (name: string) =>
				expect(async () => {
					if (await menu.isVisible()) return;
					const one = (await controls(panel)).find((c) => c.name === name);
					await panel
						.locator(CONTROLS)
						.nth(one?.at ?? -1)
						.click({ timeout: 1000 });
					await expect(menu).toBeVisible({ timeout: 1000 });
				}).toPass({ timeout: 10_000 });
			await open(page, agent);
			const toPress = new Set((await controls(panel)).map(({ name }) => name));
			expect(toPress.size).toBeGreaterThan(5);
			/** The entries of each menu that are still to press, by the button that opens it. */
			const inMenus = new Map<string, Set<string>>();
			for (let pages = 0; toPress.size > 0; pages++) {
				// What a press took away (a request that is answered) is there again in a page that is opened anew.
				expect(pages, `left: ${[...toPress].join()}`).toBeLessThan(40);
				if (pages > 0) {
					// Hide and the sizes are kept from page to page.
					await page.evaluate(() => localStorage.clear());
					await open(page, agent);
				}
				for (;;) {
					const next = (await controls(panel)).find(({ name }) =>
						toPress.has(name),
					);
					if (!next) break;
					const { at, name } = next;
					if (!inMenus.has(name)) await press(panel, at, name);
					else await openMenu(name);
					if (!(await menu.isVisible())) {
						toPress.delete(name);
						await page.keyboard.press("Escape");
						continue;
					}
					const entries = await controls(menu);
					const left =
						inMenus.get(name) ?? new Set(entries.map((entry) => entry.name));
					inMenus.set(name, left);
					const entry = entries.find((entry) => left.has(entry.name));
					if (entry) {
						left.delete(entry.name);
						// The menu goes with any press: what counts is what else has changed.
						await page.keyboard.press("Escape");
						await expect(menu).toHaveCount(0);
						await page.evaluate(() => {
							(document.activeElement as HTMLElement)?.blur();
							document.body.dataset.standInAction = "";
						});
						const before = await state(page);
						await openMenu(name);
						await menu.locator(CONTROLS).nth(entry.at).click();
						await expect(menu).toHaveCount(0);
						await expect
							.poll(() => state(page), { timeout: 1500, intervals: [30, 100] })
							.not.toBe(before)
							.catch(() => idle.push(`${name} › ${entry.name}`));
					}
					await page.keyboard.press("Escape");
					if (!entry || left.size === 0) toPress.delete(name);
					else if ((await menu.count()) > 0)
						await page.keyboard.press("Escape");
					// The menu that has just closed is no menu that the next press opened.
					await expect(menu).toHaveCount(0);
				}
			}
			expect(inMenus.size).toBeGreaterThan(1);
			expect(idle).toEqual([]);
		});

	test("what leads out of this piece says so", async ({ page }) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		const toast = page.locator("[data-sonner-toast]");
		await button(page, "Review").last().click();
		await expect(toast.first()).toHaveText("Stand-in: Review opens here");
		await button(page, "Undo…").click();
		await expect(toast.first()).toHaveText(
			"Stand-in: the list of Undo opens here",
		);
		await region(page, "sidebar")
			.getByRole("button", { name: "Settings" })
			.click();
		await expect(toast.first()).toHaveText("Stand-in: Settings open here");
	});
});

test.describe("Latest", () => {
	const latest = (page: Page) => button(page, /^Latest/);
	const turns = (page: Page) => region(page, "agent").getByRole("log");
	const scrolledUp = async (page: Page) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await turns(page).hover();
		await page.mouse.wheel(0, -300);
		await expect(latest(page)).toBeVisible();
	};

	test("what the agent does now can be read beside it, where a line was opened over the end", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 620, requests: "tool" });
		await answer(page, "Allow once");
		await region(page, "agent")
			.locator("[data-slot=answer-record] button")
			.last()
			.click();
		await expect(latest(page)).toBeVisible();
		const live = await region(page, "agent")
			.locator("[data-slot=live-line]")
			.evaluate((el) => {
				const words = document.createRange();
				words.selectNodeContents(el);
				return words.getBoundingClientRect().right;
			});
		const box = await latest(page).boundingBox();
		if (!box) throw new Error("no button");
		expect(live).toBeLessThan(box.x);
	});

	test("focus on it scrolls nothing, and it stays while it has focus", async ({
		page,
	}) => {
		await scrolledUp(page);
		const top = () => turns(page).evaluate((el) => el.scrollTop);
		await expect.poll(top).toBeGreaterThan(0);
		await settle(page);
		const at = await top();
		await messageField(page).focus();
		for (let i = 0; i < 12; i++) {
			await page.keyboard.press("Shift+Tab");
			if (await latest(page).evaluate((el) => el === document.activeElement))
				break;
		}
		await expect(latest(page)).toBeFocused();
		await settle(page);
		expect(await top()).toBe(at);
		// The person scrolls to the end with it in focus: it is not taken from under them.
		await turns(page).hover();
		await page.mouse.wheel(0, 2000);
		await expect
			.poll(() =>
				turns(page).evaluate(
					(el) => el.scrollHeight - el.clientHeight - el.scrollTop,
				),
			)
			.toBeLessThanOrEqual(1);
		await settle(page);
		await expect(latest(page)).toBeFocused();
		await messageField(page).focus();
		await expect(latest(page)).toHaveCount(0);
	});

	test("pressing it leads to the end, with focus on the heading of the newest turn", async ({
		page,
	}) => {
		await scrolledUp(page);
		await latest(page).focus();
		await page.keyboard.press("Enter");
		await expect(
			slot(page, "agent-turn").last().getByRole("heading").first(),
		).toBeFocused();
		await expect(latest(page)).toHaveCount(0);
		expect(
			await turns(page).evaluate((el) =>
				Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
			),
		).toBeLessThanOrEqual(1);
	});
});

test.describe("the composer in one row", () => {
	const LOW = { width: 960, height: 640, requests: "long" } as const;

	test('"+" has Attach, the model and the limits, and Permissions opens from there', async ({
		page,
	}) => {
		await openShell(page, LOW);
		await expect(limits(page)).toBeHidden();
		await button(page, "Attach, model and limits").click();
		const menu = page.getByRole("menu");
		for (const words of [
			"From the project…",
			"From this computer…",
			"Limits of this session",
			"Codex",
		])
			await expect(
				menu.getByText(words, { exact: false }).first(),
			).toBeVisible();
		await expect(menu.getByRole("menuitemradio")).toHaveCount(6);
		await menu
			.getByRole("menuitem", { name: "Permissions of this session…" })
			.click();
		await expect(
			popover(page).getByRole("heading", { level: 2 }),
		).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(button(page, "Attach, model and limits")).toBeFocused();
	});

	test("says how much is attached while nobody is in it; a press leads to the chips", async ({
		page,
	}) => {
		await openShell(page, LOW);
		await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
		const count = button(page, /^2 attached: Your view, RNA-001 Stem 3/);
		await expect(count).toBeVisible();
		await expect(count).toHaveText("2 attached");
		await expect(chips(page)).toHaveCount(0);
		await count.click();
		await expect(messageField(page)).toBeFocused();
		await expect(chips(page)).toHaveCount(1);
		await expect(count).toBeHidden();
	});

	/** What the limits' button says in the row, and whether the field stands on the same height. */
	const inTheRow = async (page: Page) => {
		const [field, of] = [
			await messageField(page).boundingBox(),
			await limits(page).boundingBox(),
		];
		if (!field || !of) throw new Error("they are not drawn");
		return {
			...(await drawnForm(page)),
			below: of.y >= field.y + field.height - 1,
			field: field.width,
		};
	};

	test("the limits are named in it: shield, name and +1", async ({ page }) => {
		await openShell(page, { width: 720, height: 450 });
		await page.getByRole("button", { name: "Show", exact: true }).click();
		expect(await inTheRow(page)).toMatchObject({
			words: "Work in this project",
			cut: false,
			below: false,
		});
		await answer(page, "Allow for this session");
		await expect(limits(page)).toHaveText(/\+1$/);
		const { words, below, field } = await inTheRow(page);
		expect(words).toBe("Work in this project +1");
		expect(below).toBe(false);
		expect(field).toBeGreaterThanOrEqual(150);
		await limits(page).hover();
		await expect(page.locator("[data-slot=tooltip-content]")).toHaveText(
			/^Work in this project\. 1 command may run without these limits\./,
		);
	});

	test("where it is narrow they stand there only while something goes beyond them, and then on a second row", async ({
		page,
	}) => {
		// A short command: all of it is in view, and it can be allowed at once.
		await openShell(page, { width: 960, height: 500 });
		await expect(limits(page)).toBeHidden();
		await answer(page, "Allow for this session");
		await expect(limits(page)).toBeVisible();
		const { words, below, field } = await inTheRow(page);
		expect(words).toBe("Work in this project +1");
		expect(below).toBe(true);
		// The two rows do not touch, and they end at one edge.
		const [count, stops, sends] = await Promise.all(
			[button(page, /^2 attached/), slot(page, "stop"), slot(page, "send")].map(
				(at) => at.boundingBox(),
			),
		);
		if (!count || !stops || !sends) throw new Error("they are not drawn");
		expect(stops.y - (count.y + count.height)).toBe(4);
		expect(count.x + count.width).toBe(sends.x + sends.width);
		// The person goes on writing in as much room as before.
		expect(field).toBeGreaterThanOrEqual(150);
		await messageField(page).click();
		expect((await inTheRow(page)).field).toBeGreaterThanOrEqual(300);
	});

	test("No limits stands there in every width", async ({ page }) => {
		for (const [width, height] of [
			[960, 500],
			[720, 450],
		]) {
			await openShell(page, { width, height, limits: "none" });
			if (width < 868)
				await page.getByRole("button", { name: "Show", exact: true }).click();
			expect((await inTheRow(page)).words).toBe("No limits");
		}
	});
});

test.describe("what a session is called", () => {
	/** Every place in the window that names an agent's session, seen or only told, by the name that it uses. */
	const named = (page: Page) =>
		page.evaluate(() => {
			const names = new Set<string>();
			const read = (words: string | null) => {
				for (const [, name] of (words ?? "").matchAll(
					/(?:^|[^\w-])(Agent(?: \d+)?)(?= \(Codex\)| asks| replaces| run| ·|$|, )/g,
				))
					names.add(name);
			};
			for (const el of document.querySelectorAll("[data-shell] *")) {
				for (const node of el.childNodes)
					if (node instanceof Text) read(node.textContent);
				for (const name of ["aria-label", "title", "placeholder"])
					read(el.getAttribute(name));
			}
			return [...names];
		});

	test("Agent while the project has started one, and from the second on its number everywhere, which stays", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, sessions: 1 });
		const sidebar = region(page, "sidebar");
		await expect(slot(page, "request-card").getByRole("heading")).toHaveText(
			"Agent (Codex) asks to run a command",
		);
		await expect(
			page.getByLabel("Write to Agent", { exact: true }),
		).toBeVisible();
		await expect(sidebar).not.toContainText(/Agent \d/);
		expect(await named(page)).toEqual(["Agent"]);

		await pageMenu(page, "menuitemcheckbox", "Two sessions");
		await expect(slot(page, "request-card").getByRole("heading")).toHaveText(
			"Agent 1 (Codex) asks to run a command",
		);
		await expect(
			page.getByLabel("Write to Agent 1", { exact: true }),
		).toBeVisible();
		await expect(sidebar).toContainText("Agent 1 · Stand-in session");
		await expect(sidebar).toContainText("Agent 2 · Another");
		expect((await named(page)).sort()).toEqual(["Agent 1", "Agent 2"]);

		// The page cannot take the second one's start back: what was shown stays.
		await page.getByRole("button", { name: /^Project Stand-in/ }).click();
		await expect(
			page.getByRole("menuitemcheckbox", { name: /^Two sessions/ }),
		).toHaveAttribute("aria-disabled", "true");
	});
});

test.describe("what is told without going there", () => {
	/** Everything the polite regions of the page are given, from the first moment. */
	const listen = (page: Page) =>
		page.addInitScript(() => {
			const all: string[] = [];
			(window as unknown as { told: string[] }).told = all;
			new MutationObserver((changes) => {
				for (const { addedNodes } of changes)
					for (const node of addedNodes)
						if (
							node instanceof Element &&
							node.parentElement?.matches("[data-slot=announcer]")
						)
							all.push(node.textContent ?? "");
			}).observe(document, { childList: true, subtree: true });
		});
	const told = (page: Page) =>
		page.evaluate(() => (window as unknown as { told: string[] }).told);

	test("one whole turn: the message, two requests, the end, and nothing of what the agent writes", async ({
		page,
	}) => {
		await listen(page);
		await openShell(page, { ...WIDE, agent: "finished" });
		await messageField(page).fill("Colour a UMAP by it");
		await messageField(page).press("Enter");
		await expect(slot(page, "request-card")).toBeVisible();
		await holdOne(page);
		await answer(page, "Allow once");
		await expect(slot(page, "request-card")).toContainText("embed");
		await answer(page, "Allow once");
		await expect(slot(page, "turn-summary").last()).toContainText("Done", {
			timeout: 10_000,
		});
		const key = (await page.evaluate(() => /Mac/.test(navigator.platform)))
			? "Shift Command R"
			: "Control Shift R";
		await expect
			.poll(async () => (await told(page)).slice(0, 4))
			.toEqual([
				`Agent 1 asks to run pip install umap-learn==0.5.7. Press ${key} to go to it.`,
				"Message held",
				"Agent 1 asks to run python analysis/embed.py …",
				"Done",
			]);
		// There is one such region, and it is not in the panel, which can be closed.
		await expect(page.locator("[data-slot=announcer]")).toHaveCount(1);
		await expect(
			region(page, "agent").locator("[data-slot=announcer]"),
		).toHaveCount(0);
	});

	test("what is chosen for the next turn, in the words that the composer shows", async ({
		page,
	}) => {
		await listen(page);
		await openShell(page, { ...WIDE, agent: "working" });
		await choose(page, "Read only");
		await expect(lines(page)).toContainText("From the next turn: Read only");
		await expect
			.poll(() => told(page))
			.toEqual(["From the next turn: Read only"]);
		// What the running turn has is no change, and there is nothing to say of it.
		await choose(page, "Work in this project");
		await expect(lines(page)).toHaveCount(0);
		await choose(page, "Ask first");
		await expect
			.poll(() => told(page))
			.toEqual([
				"From the next turn: Read only",
				"From the next turn: Ask first",
			]);
	});

	test("one never takes the place of another, and each stays long enough to be read out", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "working" });
		await page.evaluate(() => window.shellDev?.ask());
		await holdOne(page);
		await page.waitForTimeout(2000);
		const region = page.locator("[data-slot=announcer]");
		await expect(region).toContainText("asks to run");
		await expect(region).toContainText("Message held");
	});

	test("a long command is cut to its first line, and with the panel closed it says where the request waits", async ({
		page,
	}) => {
		await listen(page);
		await openShell(page, { ...WIDE, agent: "finished" });
		await messageField(page).fill("Go on");
		await messageField(page).press("Enter");
		await toggle(page, "agent").click();
		await expect
			.poll(() => told(page), { timeout: 8000 })
			.toEqual([
				"Agent 1 asks to run pip install umap-learn==0.5.7. It waits in the agent panel.",
			]);
		for (const line of await told(page)) expect(line).not.toContain("\n");
	});

	test("a new selection that is offered, and that it is not attached", async ({
		page,
	}) => {
		await listen(page);
		await openShell(page, { ...WIDE, agent: "finished" });
		await messageField(page).fill("Is it paired?");
		await page
			.getByRole("button", { name: "Stand-in selection control" })
			.click();
		await expect
			.poll(() => told(page))
			.toEqual(["New selection: RNA-001:12. Offered, not attached."]);
	});

	test("the other ends of a turn", async ({ page }) => {
		for (const [end, words] of [
			["stop", "Stopped by you"],
			["failed", "Failed: stream disconnected before completion"],
			["interrupted", /^Interrupted/],
		] as const) {
			await listen(page);
			await openShell(page, { ...WIDE, agent: "working" });
			if (end === "stop") await button(page, "Stop").click();
			else await page.evaluate((how) => window.shellDev?.end(how), end);
			await expect.poll(async () => (await told(page)).length).toBe(1);
			expect((await told(page))[0]).toMatch(
				words instanceof RegExp ? words : new RegExp(`^${words}`),
			);
		}
	});
});

test.describe("with the panel closed", () => {
	for (const [agent, words] of [
		["failed", "Agent failed"],
		["stopped", "Agent stopped"],
		["finished", "Agent finished"],
	] as const)
		test(`the title row says "${words}", and leads to the summary`, async ({
			page,
		}) => {
			await openShell(page, { ...WIDE, agent });
			await toggle(page, "agent").click();
			const state = region(page, "titlerow").getByRole("button", {
				name: words,
			});
			await expect(state).toBeVisible();
			await state.click();
			await expect(
				slot(page, "turn-summary").last().getByRole("heading"),
			).toBeFocused();
		});
});

test.describe("a window with one pane", () => {
	const NARROW = { width: 720, height: 800 };
	const strip = (page: Page) => region(page, "strip");

	test("F6 goes from the canvas to the strip: first to Show, then to the message, and back the same way", async ({
		page,
	}) => {
		await openShell(page, NARROW);
		await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
		await page.keyboard.press("F6");
		await page.keyboard.press("F6");
		await expect
			.poll(() =>
				page.evaluate(() =>
					document.activeElement
						?.closest("[data-region]")
						?.getAttribute("data-region"),
				),
			)
			.toBe("canvas");
		await page.keyboard.press("F6");
		await expect(
			strip(page).getByRole("button", { name: /Show$/ }),
		).toBeFocused();
		await page.keyboard.press("F6");
		await expect(strip(page).getByLabel("Message to Agent 1")).toBeFocused();
		await page.keyboard.press("Shift+F6");
		await expect(
			strip(page).getByRole("button", { name: /Show$/ }),
		).toBeFocused();
		await page.keyboard.press("Shift+F6");
		await expect
			.poll(() =>
				page.evaluate(() =>
					document.activeElement
						?.closest("[data-region]")
						?.getAttribute("data-region"),
				),
			)
			.toBe("canvas");
	});

	test("with nothing waiting the strip is one stop, the message", async ({
		page,
	}) => {
		await openShell(page, { ...NARROW, agent: "finished" });
		await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
		for (let i = 0; i < 3; i++) await page.keyboard.press("F6");
		await expect(strip(page).getByLabel("Message to Agent 1")).toBeFocused();
	});
});

test.describe("a Stop that takes long", () => {
	const live = (page: Page) => slot(page, "live-line");
	const REASON = "Use the first two principal components instead";
	/** Deny… is pressed, a reason is written, and the four answers stand there again. */
	const write = async (page: Page) => {
		await openShell(page, { ...WIDE, stop: "slow" });
		await answer(page, "Deny…");
		await page.getByLabel("Why (optional)").fill(REASON);
		await button(page, "Back").click();
	};

	test("a reason that was written is in the message box at once, and stays there when the turn has ended", async ({
		page,
	}) => {
		await page.clock.install();
		await write(page);
		await answer(page, "Deny and stop");
		await expect(live(page)).toContainText("Stopping…");
		await expect(messageField(page)).toHaveValue(REASON);
		await expect(page.locator("[data-slot=announcer]")).toContainText(
			"Stopping. Your reason comes back to the message box.",
		);
		await page.clock.runFor(10_500);
		// How it ended, for whoever looked away: it took force, and nothing is lost by it.
		const shutDown =
			"The agent did not stop by itself, so Studio shut it down. Your next message starts it again, with this conversation.";
		await expect(slot(page, "turn-summary").last()).toContainText(
			"Stopped by you",
		);
		await expect(slot(page, "turn-summary").last()).toContainText(shutDown);
		await expect(page.locator("[data-slot=announcer]")).toContainText(
			`Stopped by you. ${shutDown}`,
		);
		await expect(messageField(page)).toHaveValue(REASON);
		await expect(slot(page, "composer")).toContainText(
			"Not sent: the turn was stopped",
		);
	});

	test("a stop that goes on is heard of once more, and not every second", async ({
		page,
	}) => {
		await page.clock.install();
		await openShell(page, { ...WIDE, agent: "working", stop: "slow" });
		// The page's clock runs on by itself between two steps, on a slow machine for seconds: past the forced shutdown, and past
		// the time a line stays. Held, it goes only as far as it is told.
		await hold(page);
		// Each line is kept as it is announced, so one that has gone again counts too.
		await page.locator("[data-slot=announcer]").evaluate((at) => {
			const heard: string[] = [];
			(window as unknown as { heard: string[] }).heard = heard;
			new MutationObserver((changes) => {
				for (const { addedNodes } of changes)
					for (const line of addedNodes) heard.push(line.textContent ?? "");
			}).observe(at, { childList: true });
		});
		const stillStopping = () =>
			page.evaluate(() =>
				(window as unknown as { heard: string[] }).heard.filter((line) =>
					line.startsWith("Still stopping"),
				),
			);
		const once = [
			"Still stopping. If it goes on, Studio shuts the agent down. You need not do anything.",
		];
		await button(page, "Stop").click();
		await page.clock.runFor(2500);
		expect(await stillStopping()).toEqual([]);
		await page.clock.runFor(700);
		await expect.poll(stillStopping).toEqual(once);
		for (let second = 0; second < 5; second++) {
			await page.clock.runFor(1000);
			expect(await stillStopping()).toEqual(once);
		}
	});

	test("of an agent that stops by itself nothing is said of force", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "working" });
		await button(page, "Stop").click();
		await expect(slot(page, "turn-summary").last()).toContainText(
			"Stopped by you",
		);
		await expect(region(page, "agent")).not.toContainText("shut it down");
	});

	test("where something is written there already, the record keeps the reason", async ({
		page,
	}) => {
		await write(page);
		await messageField(page).fill("Then label the families");
		await page.keyboard.press(`${MOD}+.`);
		await expect(live(page)).toContainText("Stopping…");
		await expect(messageField(page)).toHaveValue("Then label the families");
		const record = slot(page, "answer-record").filter({ hasText: "Cancelled" });
		await record.getByRole("button").first().click();
		await expect(record).toContainText("Your reason, not sent");
		await expect(record).toContainText(REASON);
	});

	test("in a narrow strip it says so in one line", async ({ page }) => {
		await page.clock.install();
		await openShell(page, {
			width: 480,
			height: 800,
			agent: "working",
			stop: "slow",
		});
		const strip = page.locator('[data-slot="composer-one-row"]:visible');
		await strip.locator("[data-slot=stop]").click();
		await page.clock.runFor(4500);
		const line = strip.locator("[data-slot=live-line]");
		await expect(line).toHaveText(
			/^Stopping… 0:04 Studio shuts it down at 0:10 if it goes on\.$/,
		);
		expect((await line.boundingBox())?.height).toBeLessThan(24);
		/** Nothing of it is cut. */
		const whole = (at: Locator) =>
			at.evaluate((el) =>
				[el, ...el.querySelectorAll("*")].every(
					(one) => one.scrollWidth <= one.clientWidth + 1 || !one.clientWidth,
				),
			);
		expect(await whole(line)).toBe(true);
		// The panel with the summary is out of sight here: the strip says by itself that it took force.
		await page.clock.runFor(6500);
		const ended = page.locator("[data-slot=ended]:visible");
		await expect(ended).toHaveText(
			/^Stopped by you · \d+:\d+ · your next message restarts the agent$/,
		);
		expect(await whole(ended)).toBe(true);
	});

	test("a message that is put back while the turn stops is a draft", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "working", stop: "slow" });
		await messageField(page).fill("Then label the families");
		await page.keyboard.press("Enter");
		await button(page, "Withdraw").click();
		await page.keyboard.press(`${MOD}+.`);
		await expect(live(page)).toContainText("Stopping…");
		await button(page, "Put back").click();
		await expect(messageField(page)).toHaveValue("Then label the families");
		await expect(slot(page, "composer")).not.toContainText("Held");
	});

	test("it offers no second way to stop the turn", async ({ page }) => {
		await openShell(page, { ...WIDE, agent: "working", stop: "slow" });
		await button(page, "Limits: Work in this project").click();
		await page.getByRole("menuitemradio", { name: /^Ask first/ }).click();
		const now = button(page, "Stop the turn and apply now");
		await now.click();
		await expect(live(page)).toContainText("Stopping…");
		await expect(now).toHaveCount(0);
		await expect(slot(page, "composer")).toContainText(
			"From the next turn: Ask first",
		);
	});

	for (const [asked, press] of [
		["by its button", (page: Page) => goAndPress(button(page, /^Stop/))],
		["by its key", (page: Page) => page.keyboard.press(`${MOD}+.`)],
		[
			"by the answer that stops",
			(page: Page) => goAndPress(button(page, "Deny and stop")),
		],
	] as const)
		test(`says so, then for how long and what comes next, and cannot be asked for twice: ${asked}`, async ({
			page,
		}) => {
			await page.clock.install();
			await openShell(page, { ...WIDE, requests: 2, stop: "slow" });
			await expect(button(page, "Allow once")).not.toHaveAttribute(
				"aria-disabled",
			);
			await hold(page);
			await messageField(page).focus();
			await press(page);
			await expect(live(page)).toHaveText("Stopping…");
			// What waited is refused at once: nothing can be allowed any more.
			await expect(slot(page, "request-card")).toHaveCount(0);
			// Stop stands where it stood, so that a second press lands on nothing else.
			const stop = button(page, "Stopping");
			await expect(stop).toHaveAttribute("aria-disabled", "true");
			await stop.click({ force: true });
			await expect(page.getByRole("menu")).toHaveCount(0);
			await page.clock.runFor(2500);
			await expect(live(page)).toHaveText("Stopping…");
			await page.clock.runFor(700);
			await expect(live(page)).toHaveText(
				/^Stopping… 0:03 If it has not stopped by 0:10, Studio shuts the agent down\. You need not do anything\.$/,
			);
			// Whoever stopped it by the keyboard is still in the panel.
			expect(
				await region(page, "agent").evaluate((panel) =>
					panel.contains(document.activeElement),
				),
			).toBe(true);
			// The key does not begin it anew, and no message is taken that would only come back.
			await messageField(page).fill("Then label the families");
			await page.keyboard.press(`${MOD}+.`);
			await page.keyboard.press("Enter");
			await expect(slot(page, "composer")).toContainText(
				"The agent is stopping. You can send this in a moment.",
			);
			await expect(messageField(page)).toHaveValue("Then label the families");
			await page.clock.runFor(7000);
			await expect(live(page)).toHaveCount(0);
			await expect(slot(page, "turn-summary").last()).toContainText(
				"Stopped by you",
			);
			await expect(messageField(page)).toHaveValue("Then label the families");
			const cancelled = slot(page, "answer-record").filter({
				hasText: "Cancelled: you stopped the turn",
			});
			await expect(cancelled).toHaveCount(
				asked === "by the answer that stops" ? 1 : 2,
			);
		});
});

test.describe("Stop, wherever the person is", () => {
	const ended = (page: Page) => slot(page, "turn-summary").last();
	const live = (page: Page) => slot(page, "live-line");
	const running = { ...WIDE, agent: "working" } as const;

	for (const [where, go] of [
		["before anything was pressed", async () => {}],
		[
			"in the canvas",
			(page: Page) => region(page, "canvas").getByRole("tab").first().focus(),
		],
		[
			"in the sidebar",
			(page: Page) =>
				region(page, "sidebar").getByRole("button").first().focus(),
		],
	] as const)
		test(`its key stops the turn with focus ${where}`, async ({ page }) => {
			await openShell(page, running);
			await go(page);
			await page.keyboard.press(`${MOD}+.`);
			await expect(ended(page)).toContainText("Stopped by you");
		});

	test("its key is a job's in the lower panel, and nobody's behind a dialog or with no Stop in sight", async ({
		page,
	}) => {
		await openShell(page, running);
		await toggle(page, "dock").click();
		await region(page, "dock").getByRole("button").first().focus();
		await page.keyboard.press(`${MOD}+.`);
		await page.evaluate(() => {
			const dialog = document.createElement("div");
			dialog.setAttribute("aria-modal", "true");
			document.body.append(dialog);
			(document.activeElement as HTMLElement).blur();
		});
		await page.keyboard.press(`${MOD}+.`);
		await page.evaluate(() =>
			document.querySelector("body > [aria-modal]")?.remove(),
		);
		await toggle(page, "agent").click();
		await expect(slot(page, "stop")).toBeHidden();
		await page.keyboard.press(`${MOD}+.`);
		await toggle(page, "agent").click();
		await expect(slot(page, "stop")).toBeVisible();
		await expect(live(page)).toHaveAttribute("data-state", "running");
	});

	for (const [size, open] of [
		["in a wide window", running],
		["in a low one", { ...running, width: 900, height: 480 }],
	] as const)
		test(`a second press on it does nothing, ${size}`, async ({ page }) => {
			await openShell(page, open);
			const stop = slot(page, "stop");
			const box = await stop.boundingBox();
			if (!box) throw new Error("Stop is not drawn");
			const at = [box.x + box.width / 2, box.y + box.height / 2] as const;
			await page.mouse.click(...at);
			await expect(live(page)).toHaveCount(0);
			await page.mouse.click(...at);
			await expect(page.getByRole("menu")).toHaveCount(0);
			expect(await stop.boundingBox()).toEqual(box);
			// However long the pointer stays there: whoever goes on pressing opens nothing.
			await page.waitForTimeout(1300);
			await page.mouse.click(...at);
			await expect(stop).toHaveAccessibleName("The turn has ended");
			await expect(page.getByRole("menu")).toHaveCount(0);
			await page.mouse.move(box.x, box.y - 200);
			// It goes a moment later.
			await expect(stop).toHaveCount(0);
			await expect(page.getByRole("menu")).toHaveCount(0);
		});

	test("while it has focus it stays, and Enter on it sends nothing", async ({
		page,
	}) => {
		await openShell(page, running);
		await messageField(page).fill("Not finished");
		const messages = await slot(page, "person-message").count();
		const stop = slot(page, "stop");
		await stop.focus();
		await page.keyboard.press("Enter");
		await expect(ended(page)).toContainText("Stopped by you");
		await page.waitForTimeout(1300);
		await page.keyboard.press("Enter");
		await expect(stop).toBeFocused();
		await expect(messageField(page)).toHaveValue("Not finished");
		await expect(slot(page, "person-message")).toHaveCount(messages);
		// It goes a moment after focus has left it.
		await page.keyboard.press("Shift+Tab");
		await expect(stop).toHaveCount(0);
	});

	test("in a terminal its key is the terminal's", async ({ page }) => {
		await openShell(page, running);
		await page.evaluate(() => {
			const terminal = document.createElement("div");
			terminal.dataset.keyScope = "terminal";
			terminal.innerHTML = "<button type=button>shell</button>";
			document.querySelector('[data-region="canvas"]')?.append(terminal);
			terminal.querySelector("button")?.focus();
		});
		await page.keyboard.press(`${MOD}+.`);
		await page.waitForTimeout(200);
		await expect(live(page)).toHaveAttribute("data-state", "running");
	});

	test("on the canvas alone the strip says how the turn ended, until the person has been to the agent", async ({
		page,
	}) => {
		await openShell(page, { width: 720, height: 900, agent: "working" });
		const strip = page.locator('[data-slot="composer-one-row"]:visible');
		await expect(strip.locator("[data-slot=live-line]")).toBeVisible();
		await strip.locator("[data-slot=stop]").click();
		const line = strip.locator("[data-slot=ended]");
		await expect(line).toHaveText(/^Stopped by you · \d\d:\d\d$/);
		await page
			.getByRole("button", { name: /^Agent/ })
			.first()
			.click();
		await expect(ended(page)).toContainText("Stopped by you");
		await page.getByRole("button", { name: "Canvas", exact: true }).click();
		await expect(strip).toBeVisible();
		await expect(line).toHaveCount(0);
	});
});

test.describe("what Studio does not know, it says", () => {
	const FAILED = { ...WIDE, agent: "failed" } as const;
	/** A message is handed over only after a turn that completed. */
	const FINISHED = { ...WIDE, agent: "finished" } as const;
	const words =
		"Then do the same for the loops, and write the counts to results/loops.csv";
	const back = (page: Page) => slot(page, "message-from-record");
	const putBack = (page: Page) => button(page, "Put in the message box");

	test("an answer that may not have reached the agent: at its record without opening it, and in the summary", async ({
		page,
	}) => {
		await openShell(page, { ...FAILED, became: "unknown" });
		const record = slot(page, "answer-record");
		const note =
			"It is not known whether the agent got this answer: Studio's service stopped. The command may have run: ask the agent to check.";
		await expect(record).toContainText("You allowed this once");
		await expect(slot(page, "answer-note")).toHaveText(note);
		await expect(record).toHaveAccessibleDescription(note);
		await expect(
			record.getByRole("button").first(),
		).toHaveAccessibleDescription(note);
		// "This turn changed nothing" would be a guess.
		await expect(slot(page, "turn-summary").last()).toContainText(
			"No change seen in the project folder",
		);
		await expect(slot(page, "turn-summary").last()).toContainText(
			"Ran 1 command, which failed; 1 more may have run",
		);
		await expect(slot(page, "turn-summary").last()).toContainText(
			"What may have run had none of this session's limits. Studio cannot tell what it did.",
		);
	});

	test("an answer that is not written down: at the record of the one that allowed something, and of no other", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, became: "unrecorded" });
		await answer(page, "Allow once");
		const note = slot(page, "answer-note");
		await expect(note).toHaveText(
			"The agent got this answer before Studio could write it into this session's record.",
		);
		await expect(slot(page, "request-card")).toContainText("embed.py");
		await answer(page, "Allow once");
		await expect(slot(page, "answer-record")).toHaveCount(2);
		await expect(note).toHaveCount(1);
	});

	test("an approval for the session that could not answer: the card says why it asks", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, became: "not-given" });
		await expect(slot(page, "request-card")).toContainText(
			"You allowed this for the session, but that answer did not reach the agent. Please answer here. If you deny it, what you allowed for the session ends too.",
		);
		const kept = "Limits: Work in this project · 1 exception";
		await expect(limits(page)).toHaveAccessibleName(kept);
		await answer(page, "Allow once");
		await expect(slot(page, "answer-record")).toHaveCount(1);
		await expect(limits(page)).toHaveAccessibleName(kept);
	});

	test("allowed for the session once more, a command has one approval, and one Revoke ends it", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, became: "not-given" });
		await answer(page, "Allow for this session");
		await expect(limits(page)).toHaveAccessibleName(
			"Limits: Work in this project · 1 exception",
		);
		await openPermissions(page);
		const revoke = popover(page).getByRole("button", { name: /^Revoke/ });
		await expect(revoke).toHaveCount(1);
		await revoke.click();
		await expect(limits(page)).toHaveAccessibleName(
			"Limits: Work in this project",
		);
	});

	for (const no of ["Deny…", "Deny and stop"])
		test(`${no} is the last word on a command: the approval that covers it ends with it, and the agent asks again`, async ({
			page,
		}) => {
			test.setTimeout(60_000);
			await openShell(page, { ...WIDE, became: "not-given" });
			await answer(page, no);
			if (no === "Deny…") {
				await expect(
					region(page, "agent").getByLabel("Why (optional)"),
				).toBeFocused();
				await page.keyboard.type("not any more");
				await page.keyboard.press("Enter");
			}
			await expect(slot(page, "answer-note").first()).toHaveText(
				"This also revoked your approval for the session.",
			);
			await expect(limits(page)).toHaveAccessibleName(
				"Limits: Work in this project",
			);
			if (no === "Deny…") await button(page, "Stop").click();
			await messageField(page).fill("Go on without UMAP");
			await messageField(page).press("Enter");
			await expect(slot(page, "request-card")).toContainText(
				"pip install umap-learn==0.5.7",
				{ timeout: 12_000 },
			);
			// The person said no to this a moment ago, and need not remember it.
			await expect(slot(page, "request-card")).toContainText(
				no === "Deny…"
					? /You denied this at \d\d:\d\d: not any more/
					: /You denied this at \d\d:\d\d/,
			);
		});

	test("a message that may have arrived is a draft, and the box says so until it is sent or emptied", async ({
		page,
	}) => {
		await openShell(page, { ...FINISHED, became: "maybe-sent" });
		await expect(messageField(page)).toHaveValue(words);
		await expect(back(page)).toHaveCount(0);
		await expect(lines(page)).toHaveText(
			"The agent may have this message already: Studio's service stopped before it knew whether this was sent. If you send it again, the agent may do the work twice.",
		);
		await messageField(page).press("End");
		await messageField(page).pressSequentially(" please");
		await expect(lines(page)).toHaveCount(1);
		await expect(messageField(page)).toHaveAccessibleDescription(
			/^The agent may have this message already/,
		);
		await messageField(page).press(`${MOD}+a`);
		await messageField(page).press("Backspace");
		await expect(lines(page)).toHaveCount(0);
		// What was emptied by mistake comes back with what is true of it.
		await messageField(page).press(`${MOD}+z`);
		await expect(messageField(page)).toHaveValue(/ please/);
		await expect(lines(page)).toHaveCount(1);
		// Once it is sent there is nothing more to say of it.
		const all = await messageField(page).inputValue();
		await messageField(page).press("Enter");
		await expect(messageField(page)).toHaveValue("");
		await messageField(page).fill(all);
		await expect(lines(page)).toHaveCount(0);
	});

	test("a message that may have arrived is never said to be not sent: not after a Stop, and not after it was held", async ({
		page,
	}) => {
		const said = /^The agent may have this message already/;
		await openShell(page, { ...FINISHED, became: "maybe-sent" });
		// Held behind a turn that the person stops.
		await messageField(page).press(`${MOD}+a`);
		await page.keyboard.press(`${MOD}+x`);
		await messageField(page).fill("How many stems are there?");
		await expect(lines(page)).toHaveCount(0);
		await messageField(page).press("Enter");
		await messageField(page).press(`${MOD}+v`);
		await expect(messageField(page)).toHaveValue(words);
		await expect(lines(page)).toHaveText(said);
		await messageField(page).press("Enter");
		await expect(messageField(page)).toHaveValue("");
		await button(page, "Stop").click();
		await expect(messageField(page)).toHaveValue(words);
		await expect(lines(page)).toHaveText(said);
	});

	test("a draft that waits while a turn is stopped keeps what is known of it", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await openShell(page, { ...FAILED, became: "maybe-sent", stop: "slow" });
		const said = /^The agent may have this message already/;
		await expect(lines(page)).toHaveText(said);
		await button(page, "Retry").click();
		await button(page, "Stop").click();
		await expect(slot(page, "turn-summary").last()).toContainText(
			"Stopped by you",
			{ timeout: 20_000 },
		);
		await expect(messageField(page)).toHaveValue(words);
		await expect(lines(page)).toHaveText(said);
	});

	for (const [how, change] of [
		[
			"written on and taken back",
			async (page: Page) => {
				await messageField(page).press("End");
				await page.keyboard.type(" please");
				for (let i = 0; i < " please".length; i++)
					await page.keyboard.press("Backspace");
			},
		],
		[
			"made shorter",
			async (page: Page) => {
				await messageField(page).press("End");
				for (let i = 0; i < 20; i++)
					await page.keyboard.press("Shift+ArrowLeft");
				await page.keyboard.press("Backspace");
			},
		],
	] as const)
		test(`a returned draft that is ${how}, then emptied, then undone still says what it is`, async ({
			page,
		}) => {
			await openShell(page, { ...FINISHED, became: "maybe-sent" });
			await messageField(page).focus();
			await change(page);
			const text = await messageField(page).inputValue();
			await expect(lines(page)).toHaveCount(1);
			await page.keyboard.press(`${MOD}+a`);
			await page.keyboard.press("Backspace");
			await expect(lines(page)).toHaveCount(0);
			await page.keyboard.press(`${MOD}+z`);
			await expect(messageField(page)).toHaveValue(text);
			await expect(lines(page)).toHaveCount(1);
			// Another message in its place is the person's own.
			await page.keyboard.press(`${MOD}+a`);
			await page.keyboard.type("Then do the maps");
			await expect(lines(page)).toHaveCount(0);
		});

	/** What is selected in the message box, from the first of these words to the end of the last. */
	const select = (page: Page, text: string) =>
		messageField(page).evaluate((el, text) => {
			const field = el as HTMLTextAreaElement;
			const from = field.value.indexOf(text);
			field.focus();
			field.setSelectionRange(from, from + text.length);
			return from;
		}, text);

	/** The caret behind all that is written: no key does that everywhere. */
	const toTheirEnd = (page: Page) =>
		messageField(page).evaluate((el) => {
			const field = el as HTMLTextAreaElement;
			field.focus();
			field.setSelectionRange(field.value.length, field.value.length);
		});

	test("returned words that are moved to another place in the box still have what is known of them", async ({
		page,
	}) => {
		await openShell(page, { ...FINISHED, became: "unchecked-maybe-sent" });
		await messageField(page).fill("What I was writing");
		await putBack(page).click();
		expect(await select(page, `${words}\n`)).toBe(0);
		await page.keyboard.press(`${MOD}+x`);
		await expect(messageField(page)).toHaveValue("What I was writing");
		await expect(lines(page)).toHaveCount(0);
		await toTheirEnd(page);
		await page.keyboard.press("Shift+Enter");
		await page.keyboard.press(`${MOD}+v`);
		await expect(messageField(page)).toHaveValue(
			`What I was writing\n${words}\n`,
		);
		await expect(lines(page)).toHaveText(
			/^The agent may have this message already.* Read them before you send them\.$/,
		);
	});

	test("a line of the person's own that begins as the returned words do is not said to be known to the agent", async ({
		page,
	}) => {
		await openShell(page, { ...FINISHED, became: "maybe-sent" });
		await toTheirEnd(page);
		await page.keyboard.press("Shift+Enter");
		await page.keyboard.type("Then plot the stems");
		await expect(lines(page)).toHaveCount(1);
		expect(await select(page, `${words}\n`)).toBe(0);
		await page.keyboard.press("Backspace");
		await expect(messageField(page)).toHaveValue("Then plot the stems");
		await expect(lines(page)).toHaveCount(0);
	});

	test("of two messages that come back together, each keeps what is known of it", async ({
		page,
	}) => {
		const own = "Label the stems";
		await openShell(page, { ...FAILED, became: "maybe-sent" });
		await button(page, "Retry").click();
		await messageField(page).press(`${MOD}+a`);
		await page.keyboard.press(`${MOD}+x`);
		await messageField(page).fill(own);
		await messageField(page).press("Enter");
		await messageField(page).press(`${MOD}+v`);
		await button(page, "Stop").click();
		await expect(messageField(page)).toHaveValue(`${own}\n${words}`);
		await expect(lines(page)).toHaveText(
			/^The agent may have this message already/,
		);
		await select(page, `\n${words}`);
		await page.keyboard.press("Backspace");
		await expect(messageField(page)).toHaveValue(own);
		await expect(lines(page)).toHaveText("Not sent: the turn was stopped");
	});

	test("words that come in at once, as from dictation, are the person's own", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "working" });
		await messageField(page).fill("Continue");
		await messageField(page).press("Enter");
		await button(page, "Stop").click();
		await expect(messageField(page)).toHaveValue("Continue");
		await expect(lines(page)).toHaveText("Not sent: the turn was stopped");
		await messageField(page).press(`${MOD}+a`);
		await page.keyboard.press("Backspace");
		await page.keyboard.insertText("Continue");
		await expect(messageField(page)).toHaveValue("Continue");
		await expect(lines(page)).toHaveCount(0);
		await page.keyboard.insertText(" with the loops");
		await expect(lines(page)).toHaveCount(0);
	});

	test("the count of what cannot be seen goes with what cannot be seen", async ({
		page,
	}) => {
		await openShell(page, { ...FAILED, became: "unchecked" });
		await putBack(page).click();
		await expect(lines(page)).toContainText("1 character in them cannot be");
		await select(page, "\u200b");
		await page.keyboard.press("Backspace");
		await expect(messageField(page)).toHaveValue(words);
		await expect(lines(page)).toHaveText(
			"Studio cannot tell whether these are exactly the words you wrote. Read them before you send them.",
		);
		// What the person writes beside them is not counted, and a space that does not break is none that is hidden.
		await toTheirEnd(page);
		await page.keyboard.insertText("\u200b\u00a0");
		await expect(lines(page)).not.toContainText("cannot be seen");
	});

	test("returned words that go out as a held message are sent, and the outline says so", async ({
		page,
	}) => {
		await openShell(page, { ...FINISHED, became: "unchecked-maybe-sent" });
		await messageField(page).fill("How many stems are there?");
		await messageField(page).press("Enter");
		// Another message is no reason to lose the way back to them.
		await putBack(page).click();
		await expect(lines(page)).toHaveCount(1);
		await messageField(page).press("Enter");
		await expect(slot(page, "person-message").last()).toContainText("Held");
		await expect(back(page)).not.toContainText("since");
		// While they wait to be sent there is nothing to put anywhere; taken back, there is.
		await expect(putBack(page)).toHaveCount(0);
		await button(page, "Withdraw").click();
		await expect(putBack(page)).toHaveCount(1);
		await putBack(page).click();
		await messageField(page).press("Enter");
		await answer(page, "Allow once");
		await expect(slot(page, "request-card")).toContainText("embed");
		await answer(page, "Allow once");
		await expect(back(page)).toContainText("You have sent these words since.", {
			timeout: 15_000,
		});
	});

	for (const maybe of [false, true]) {
		const heading = maybe
			? "This message may have reached the agent"
			: "This message was not sent";
		const sent = maybe
			? "Studio does not know whether this was sent, and does not send it again by itself. "
			: "";

		test(`words from a record that something else changed are shown and cannot be put back; ${heading}`, async ({
			page,
		}) => {
			await openShell(page, {
				...(maybe ? FINISHED : FAILED),
				became: maybe ? "altered-maybe-sent" : "altered",
			});
			await expect(back(page).getByRole("heading")).toHaveText(heading);
			await expect(back(page)).toContainText(
				`${sent}Something other than Studio changed the file that this session is kept in. What you see here may not be what happened, and these may not be your words. To send them, write them again yourself.`,
			);
			await expect(back(page)).toContainText(words);
			await expect(slot(page, "record-attached")).toHaveText(
				"With it: RNA-001 Stem 3",
			);
			await expect(back(page).getByRole("button")).toHaveCount(0);
			await expect(back(page)).not.toContainText("Read them");
			await expect(messageField(page)).toHaveValue("");
			// Written again and sent, they stand under it: it says nothing of what was sent since.
			await messageField(page).fill(words);
			await messageField(page).press("Enter");
			const now = slot(page, "person-message").last();
			await expect(now).toContainText(words);
			const [then, since] = [
				await back(page).boundingBox(),
				await now.boundingBox(),
			];
			expect(then && since && then.y + then.height <= since.y).toBe(true);
		});

		test(`words from a record that could not be compared go to the message box by a press, and the box goes on saying what they are; ${heading}`, async ({
			page,
		}) => {
			await openShell(page, {
				...(maybe ? FINISHED : FAILED),
				became: maybe ? "unchecked-maybe-sent" : "unchecked",
			});
			await expect(back(page).getByRole("heading")).toHaveText(heading);
			await expect(back(page)).toContainText(
				`${sent}Studio cannot tell whether these are exactly the words you wrote. Read them before you send them.`,
			);
			await expect(messageField(page)).toHaveValue("");
			// What cannot be seen in them is marked, and the box, which cannot mark it, says that it is there.
			await expect(slot(page, "hidden-character")).toHaveText(
				maybe ? [] : ["U+200B"],
			);
			const raw = maybe ? words : words.replace("loops,", "loops,\u200b");
			await messageField(page).fill("What I was writing");
			await putBack(page).click();
			await expect(messageField(page)).toBeFocused();
			// The box has grown, and whoever was at the end of the turns still is.
			await settle(page);
			await expect(slot(page, "latest")).toHaveCount(0);
			await expect(putBack(page)).toBeInViewport({ ratio: 1 });
			// It stays, for the box can be emptied; and a second press adds nothing.
			await putBack(page).click();
			await expect(messageField(page)).toBeFocused();
			await expect(messageField(page)).toHaveValue(
				`${raw}\nWhat I was writing`,
			);
			await expect(lines(page)).toHaveText(
				`${maybe ? "The agent may have this message already: Studio's service stopped before it knew whether this was sent. If you send it again, the agent may do the work twice. " : ""}Studio cannot tell whether these are exactly the words you wrote. Read them before you send them.${maybe ? "" : " 1 character in them cannot be seen here."}`,
			);
			// What is sent is in view, also for whoever has gone up in the turns.
			await region(page, "agent").getByRole("log").hover();
			await page.mouse.wheel(0, -600);
			await expect(slot(page, "latest")).toBeVisible();
			await messageField(page).press("Enter");
			await expect(slot(page, "person-message").last()).toBeInViewport();
			// And it does not go on asking for what the person has done.
			await expect(back(page)).toContainText(
				"You have sent these words since.",
			);
			await expect(back(page)).not.toContainText("Read them");
			await expect(back(page)).not.toContainText("by itself");
			await expect(putBack(page)).toHaveCount(0);
		});
	}
});

test.describe("the record of an answer", () => {
	/** The turns at their beginning, as after a turn of the wheel. */
	const up = async (page: Page) => {
		const log = region(page, "agent").getByRole("log");
		if (!(await log.isVisible())) return;
		await log.hover();
		await page.mouse.wheel(0, -900);
		await expect.poll(() => log.evaluate((el) => el.scrollTop)).toBe(0);
	};
	for (const [size, by] of [
		[WIDE, "the keyboard"],
		// The request takes all the room of the turns here.
		[{ width: 900, height: 480 }, "the keyboard"],
		[WIDE, "the pointer"],
	] as const)
		for (const how of ["Allow once", "Deny and stop"])
			test(`whoever read further up and chose ${how} with ${by} ${by === "the pointer" ? "keeps their place" : "sees what came of it"}, ${size.height} px high`, async ({
				page,
			}) => {
				const choose = async () => {
					if (by === "the pointer") return answer(page, how);
					await expect(button(page, how)).not.toHaveAttribute("aria-disabled");
					await page.keyboard.press("Tab");
					await button(page, how).focus();
					await page.keyboard.press("Enter");
				};
				await openShell(page, size);
				await up(page);
				await choose();
				if (how === "Allow once") {
					await expect(slot(page, "request-card")).toContainText("embed");
					await up(page);
					await choose();
				}
				await expect(slot(page, "request-card")).toHaveCount(0);
				await settle(page);
				const log = region(page, "agent").getByRole("log");
				if (by === "the pointer")
					expect(await log.evaluate((el) => el.scrollTop)).toBe(0);
				else if (how === "Allow once")
					await expect(log.locator(":focus")).toBeInViewport({ ratio: 1 });
				else {
					// They go on in the message box, with what became of the turn in sight.
					await expect(messageField(page)).toBeFocused();
					await expect(
						slot(page, "turn-summary").last().getByRole("heading"),
					).toBeInViewport({ ratio: 1 });
				}
			});

	test("whoever scrolls up while the last command runs is not taken to the end when the turn ends", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Allow once");
		await expect(slot(page, "request-card")).toContainText("embed");
		await button(page, "Allow once").focus();
		await expect(button(page, "Allow once")).not.toHaveAttribute(
			"aria-disabled",
		);
		await page.keyboard.press("Enter");
		await expect(slot(page, "answer-record").last()).toBeFocused();
		await up(page);
		await expect(slot(page, "turn-summary")).toHaveCount(2, {
			timeout: 15_000,
		});
		await settle(page);
		expect(
			await region(page, "agent")
				.getByRole("log")
				.evaluate((el) => el.scrollTop),
		).toBe(0);
	});

	test("two denials of the same command are told apart without opening them", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Deny…");
		await page.keyboard.type("Keep it in the project");
		await page.keyboard.press("Shift+Enter");
		await page.keyboard.type("and ask again");
		await page.keyboard.press("Enter");
		await expect(slot(page, "answer-record")).toHaveCount(1);
		const why = slot(page, "answer-why");
		await expect(why).toHaveText("Your reason: Keep it in the project …");
		// Open, the record has all of it, and does not say it twice.
		await slot(page, "answer-record").getByRole("button").first().click();
		await expect(why).toBeHidden();
		await expect(slot(page, "answer-record")).toContainText("and ask again");
	});

	test("Enter on it opens it, and not the Enter that comes late from the answer", async ({
		page,
	}) => {
		await openShell(page, { width: 900, height: 620 });
		await answer(page, "Allow once");
		await answer(page, "Allow once");
		const record = slot(page, "answer-record").last();
		const opener = record.getByRole("button").first();
		await expect(record).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(opener).toHaveAttribute("aria-expanded", "false");
		await page.waitForTimeout(1100);
		await page.keyboard.press("Enter");
		await expect(opener).toHaveAttribute("aria-expanded", "true");
		await expect(opener).toBeFocused();
		// It is read now: the turns do not go on to their end over it.
		await settle(page);
		await expect(opener).toBeInViewport({ ratio: 1 });
		// The turn before this one has a summary too.
		await expect(slot(page, "turn-summary")).toHaveCount(2, {
			timeout: 12_000,
		});
		await expect(opener).toBeInViewport({ ratio: 1 });
	});

	for (const [height, how] of [
		[860, "it stays in sight"],
		[480, "whoever read it goes on to the request, for the turns have no room"],
	] as const)
		test(`a request comes while a record is open, ${height} high: ${how}`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height });
			await answer(page, "Allow once");
			await answer(page, "Allow once");
			const record = slot(page, "answer-record").last();
			await expect(record).toBeFocused();
			await page.waitForTimeout(1100);
			await page.keyboard.press("Enter");
			const opener = record.getByRole("button").first();
			await expect(opener).toHaveAttribute("aria-expanded", "true");
			await expect(opener).toBeFocused();
			await settle(page);
			await page.evaluate(() => window.shellDev?.ask());
			await expect(slot(page, "request-card")).toBeVisible();
			await settle(page);
			if (height > 480) {
				await expect(opener).toBeFocused();
				await expect(opener).toBeInViewport({ ratio: 1 });
			} else
				await expect(
					slot(page, "request-card").getByRole("heading"),
				).toBeFocused();
		});

	test("whoever reads an open record is not taken from it when the turn ends", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Allow once");
		await answer(page, "Allow once");
		const record = slot(page, "answer-record").last();
		await record.getByRole("button").first().click();
		// A press on its text, where the page's engine gives the record itself focus.
		await record.getByText("the project folder").click();
		await expect(record).toBeFocused();
		// The turn before this one has a summary too.
		await expect(slot(page, "turn-summary")).toHaveCount(2, {
			timeout: 12_000,
		});
		await expect(record).toBeFocused();
	});

	test("Retry leads to the turn that it starts", async ({ page }) => {
		await openShell(page, { width: 900, height: 620, agent: "failed" });
		await button(page, "Retry").click();
		await expect(slot(page, "person-message").last()).toBeInViewport({
			ratio: 1,
		});
		await expect(slot(page, "latest")).toHaveCount(0);
		await expect(slot(page, "live-line")).toBeInViewport({ ratio: 1 });
	});

	test("Stop by its key from the card leads to the message box", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await button(page, "Allow once").focus();
		await page.keyboard.press(`${MOD}+.`);
		await expect(slot(page, "request-card")).toHaveCount(0);
		await expect(messageField(page)).toBeFocused();
	});

	test("what opens near the foot of the turns is in view", async ({ page }) => {
		await openShell(page, { ...WIDE, agent: "stopped" });
		const record = slot(page, "answer-record");
		const log = region(page, "agent").getByRole("log");
		/** How far the end of the record is under the end of what is in view of the turns. */
		const under = () =>
			record.evaluate(
				(el) =>
					el.getBoundingClientRect().bottom -
					(el.closest("[role=log]") as HTMLElement).getBoundingClientRect()
						.bottom,
			);
		// The record is the last thing in view: its summary is under the message box, and so would be what opens.
		const off = await under();
		await log.evaluate((el, by) => {
			el.scrollTop += by;
		}, off + 30);
		await expect.poll(under).toBeCloseTo(-30, 0);
		await record.getByRole("button").first().click();
		await expect(record).toContainText("UMAP is not installed.");
		await settle(page);
		await expect.poll(under).toBeLessThanOrEqual(0);
		const height = await record.evaluate((el) => el.clientHeight);
		expect(height, "it did open").toBeGreaterThan(100);
	});
});
