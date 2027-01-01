// What the agent panel says of what an agent did, and how it says it, at /?shell (docs/design/workspace-interaction.md, sections
// 3, 4 and 6; docs/design/design-system.md, section 8): the words for the limits, the record of a turn, and the look of its parts.

import { readFileSync } from "node:fs";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { renderToStaticMarkup } from "react-dom/server";
import { turnLines } from "../src/design-system/components/turnLines";
import {
	DEV,
	drawn,
	goAndPress,
	MOD,
	messageField,
	type OpenOptions,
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
const limits = (page: Page) => button(page, /^Limits: /);
const groups = (page: Page) => slot(page, "activity-group");
const summary = (page: Page) => slot(page, "turn-summary").last();
/** The press on an answer counts once all of the command was in view: before that it shows the next part. */
const allow = async (page: Page, name = "Allow once") => {
	await expect(async () => {
		await goAndPress(button(page, name));
		await expect(slot(page, "answer-record").last()).toBeVisible({
			timeout: 300,
		});
	}).toPass();
};
const settled = (page: Page) =>
	expect(button(page, "Allow once")).not.toHaveAttribute("aria-disabled");

const DESIGN = readFileSync(
	new URL("../../../docs/design/workspace-interaction.md", import.meta.url),
	"utf8",
);
/** The cells of a table of the design text under this head, by the label in the first one. */
const table = (head: string) => {
	const [, after] = DESIGN.split(`\n${head}\n`);
	if (after === undefined) throw new Error(`no table is headed ${head}`);
	const rows = after.split("\n").slice(1);
	return new Map(
		rows
			.slice(
				0,
				rows.findIndex((row) => !row.startsWith("|")),
			)
			.map((row) => {
				const [label, says] = row
					.split("|")
					.slice(1)
					.map((cell) => cell.trim());
				return [label, says.replace(/^"|"$/g, "")] as const;
			}),
	);
};

test.describe("the words for the limits", () => {
	test("the short lines of the menu and the whole strings of Permissions are those of the design text", async ({
		page,
	}) => {
		const short = table("| Label | The short line for Codex |");
		const whole = table(
			"| Label | Codex | Runs Claude Code | Runs Claude Code, on Windows |",
		);
		expect([...short.keys()]).toEqual([
			"Read only",
			"Ask first",
			"Work in this project",
			"No limits",
		]);
		await openShell(page, { ...WIDE, agent: "finished", limits: "none" });
		for (const label of ["No limits", ...[...short.keys()].slice(0, 3)]) {
			await limits(page).click();
			const entry = page.getByRole("menuitemradio", {
				name: new RegExp(`^${label}`),
			});
			await expect(entry).toHaveText(`${label}${short.get(label)}`);
			await entry.click();
			await limits(page).click();
			await page.getByRole("menuitem", { name: "Permissions…" }).click();
			await expect(
				page.locator('[data-slot="permission-popover"]'),
			).toContainText(whole.get(label) ?? "?");
			await page.keyboard.press("Escape");
		}
	});

	test("the first message says them as sentences", async ({ page }) => {
		await openShell(page, { ...WIDE, agent: "idle" });
		await expect(slot(page, "first-message-notice")).toContainText(
			"Without asking, it changes files and runs commands in this project, and reads files outside it too.",
		);
	});

	test('no word of the window is "preset"', async ({ page }) => {
		/** All that is drawn, and all that only assistive technology or a tooltip says. */
		const words = () =>
			page.evaluate(() =>
				[document.documentElement, ...document.querySelectorAll("body *")]
					.flatMap((el) => [
						...["aria-label", "aria-description", "title", "placeholder"].map(
							(name) => el.getAttribute(name),
						),
						...[...el.childNodes]
							.filter(
								(node) => node instanceof Text && !el.matches("script, style"),
							)
							.map((node) => node.textContent),
					])
					.filter((text) => /preset/i.test(text ?? "")),
			);
		const states: Partial<OpenOptions>[] = [
			{ agent: "idle" },
			{ agent: "needs-you" },
			{ agent: "failed" },
			{ agent: "finished", limits: "none" },
		];
		for (const state of states) {
			await openShell(page, { ...WIDE, ...state });
			for (const group of await groups(page).all())
				await group.getByRole("button").first().click();
			if (state.agent === "idle")
				await button(page, "All it can do without asking").click();
			expect(await words(), JSON.stringify(state)).toEqual([]);
			await limits(page).click();
			expect(await words(), "the menu").toEqual([]);
			await page.getByRole("menuitem", { name: "Permissions…" }).click();
			expect(await words(), "Permissions").toEqual([]);
			await page.keyboard.press("Escape");
		}
		await page.keyboard.press(`${MOD}+k`);
		await expect(page.getByRole("dialog")).toBeVisible();
		expect(await words(), "the palette").toEqual([]);
	});
});

test.describe("the record of a turn", () => {
	test("a row has the command as it was asked: whole, with its line breaks", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "long" });
		await settled(page);
		const asked = await slot(page, "request-card")
			.getByRole("group", { name: "Command" })
			.evaluate((el) => el.textContent ?? "");
		expect(asked.split("\n").length).toBeGreaterThan(10);
		await allow(page);
		const ran = groups(page).last();
		await expect(ran.getByRole("button").first()).toContainText(
			"Ran 1 command",
			{ timeout: 8000 },
		);
		await ran.getByRole("button").first().click();
		const text = ran.locator('[data-slot="activity-text"]').last();
		expect(await text.evaluate((el) => el.textContent)).toBe(asked);
		// The breaks are drawn: after each of them the text goes on at the left. And nothing of it is cut.
		const drawn = await text.evaluate((el) => {
			const left = el.getBoundingClientRect().left;
			const starts: number[] = [];
			const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			for (let node = walk.nextNode(); node; node = walk.nextNode()) {
				const words = node.textContent ?? "";
				for (const { index } of words.matchAll(/\n(?=\S)/g)) {
					const range = document.createRange();
					range.setStart(node, index + 1);
					range.setEnd(node, index + 2);
					starts.push(Math.round(range.getBoundingClientRect().left - left));
				}
			}
			return { starts, cut: el.scrollHeight > el.clientHeight + 1 };
		});
		expect(drawn.starts.length).toBeGreaterThan(5);
		expect(new Set(drawn.starts)).toEqual(new Set([0]));
		expect(drawn.cut).toBe(false);
	});

	test("what is hidden in a command is drawn in its row and in the live line too", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "hiding" });
		await settled(page);
		await allow(page);
		const hidden = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/;
		const live = slot(page, "live-line");
		await expect(live).toContainText("convert.py");
		expect(await live.textContent()).not.toMatch(hidden);
		await expect(live).toContainText("U+202E");
		const ran = groups(page).last();
		await expect(ran.getByRole("button").first()).toContainText(
			"Ran 1 command",
			{ timeout: 8000 },
		);
		await ran.getByRole("button").first().click();
		await expect(ran).toContainText("U+202E");
		expect(await ran.textContent()).not.toMatch(hidden);
	});

	test("the live line has the first line of a long command alone, and says that more follows", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: 2 });
		await settled(page);
		await allow(page);
		await settled(page);
		const asked = await slot(page, "request-card")
			.getByRole("group", { name: "Command" })
			.evaluate((el) => (el.textContent ?? "").split("\n"));
		expect(asked.length).toBeGreaterThan(1);
		await allow(page);
		await expect(slot(page, "live-line")).toContainText(
			`${asked[0].replace(/\s*\\$/, "")} …`,
		);
	});

	test("a command that is cut says so here and in Permissions, above and below what is in sight", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "long" });
		await settled(page);
		await allow(page, "Allow for this session");
		const record = slot(page, "answer-record").first();
		await expect(record).toContainText("You allowed this for the session");
		await goAndPress(button(page, "Deny and stop"));
		await record.getByRole("button").first().click();
		// What was opened is brought into sight once it is there: a button that moves while it is pressed is not pressed.
		await settle(page);
		await drawn(page);
		const inRecord = slot(page, "command-again").first();
		/** From the first line to the last by the buttons: every line has stood there, and each end says what is beyond it. */
		const goThrough = async (box: Locator) => {
			const text = box.getByRole("group", { name: "Command" });
			const more = box.getByRole("button", { name: /more lines? of the/ });
			const above = box.getByRole("button", { name: /above in the command/ });
			const look = () =>
				text.evaluate((el) => {
					const lines = el.querySelector("[data-text]") as HTMLElement;
					const count = Math.round(lines.offsetHeight / 18);
					const first = Math.round(el.scrollTop / 18);
					const stand = Math.floor((el.clientHeight - 18 + 1) / 18);
					return { count, first, stand };
				});
			const { count, stand } = await look();
			expect(stand).toBeLessThan(count);
			await expect(above).toHaveCount(0);
			await expect(more).toHaveText(`${count - stand + 1} more lines`);
			for (let i = 0; i < 9 && (await more.count()) > 0; i++) {
				await more.click();
				await drawn(page);
				const { first } = await look();
				await expect(above).toHaveText(`${first + 1} lines above`);
			}
			expect((await look()).first).toBe(count - stand);
			await expect(text).toBeFocused();
			for (let i = 0; i < 9 && (await above.count()) > 0; i++) {
				await above.click();
				await drawn(page);
			}
			expect((await look()).first).toBe(0);
		};
		await inRecord.scrollIntoViewIfNeeded();
		await goThrough(inRecord);
		await limits(page).click();
		await page.getByRole("menuitem", { name: "Permissions…" }).click();
		await goThrough(page.locator("[data-slot=permission-popover] li").first());
	});

	test("a line of a command that has nothing on it is as high as any other", async ({
		page,
	}) => {
		await page.goto("/?components");
		const record = page
			.locator("[data-slot=answer-record]")
			.filter({ hasText: "Withdrawn" })
			.first();
		await record.getByRole("button").first().click();
		const heights = await record
			.locator("[data-text] > span")
			.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().height));
		expect(heights).toEqual([18, 18, 18, 18, 18]);
	});

	test("the record of an approval for the session takes it back, for as long as it is one", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await settled(page);
		await allow(page, "Allow for this session");
		await allow(page, "Allow once");
		const [forSession, once] = [0, 1].map((n) =>
			slot(page, "answer-record").nth(n),
		);
		await expect(forSession).toContainText("You allowed this for the session");
		for (const record of [forSession, once])
			await record.getByRole("button").first().click();
		const revoke = forSession.getByRole("button", { name: /^Revoke: / });
		await expect(revoke).toHaveAccessibleName(
			"Revoke: pip install umap-learn==0.5.7",
		);
		await expect(once.getByRole("button", { name: /^Revoke/ })).toHaveCount(0);
		await expect(limits(page)).toHaveAccessibleName(/1 exception$/);
		await revoke.focus();
		await page.keyboard.press("Enter");
		await expect(revoke).toHaveCount(0);
		await expect(limits(page)).not.toHaveAccessibleName(/exception/);
		// Focus stays with the record, the turn has a line, and it is told.
		await expect(forSession.getByRole("button").first()).toBeFocused();
		await expect(slot(page, "answer-record").last()).toHaveText(
			/^You revoked your approval of/,
		);
		await expect(page.locator("[data-slot=announcer]")).toContainText(
			"You revoked your approval of pip install umap-learn==0.5.7.",
		);
	});

	test("while a request is in its card its group has no line; the line comes with the answer", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await settled(page);
		const before = await groups(page).count();
		// The request says that it waits: no line beside it does.
		await expect(slot(page, "live-line")).toHaveCount(0);
		await allow(page);
		await expect(groups(page)).toHaveCount(before + 1);
		await expect(groups(page).last()).toContainText("Ran 1 command");
	});

	test("a turn that failed has the runtime's error on a line of its own under its title, and Retry first", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "failed" });
		const title = summary(page).getByRole("heading");
		await expect(title).toHaveText("Failed · 07:12");
		const because = summary(page).getByText(
			"stream disconnected before completion",
			{ exact: true },
		);
		await expect(because).toBeVisible();
		const [a, b] = [await title.boundingBox(), await because.boundingBox()];
		expect(b?.y).toBeGreaterThanOrEqual((a?.y ?? 0) + (a?.height ?? 0));
		// The title itself opens what else there is to know; of what can be done Retry is the first.
		await expect(summary(page).getByRole("button").nth(1)).toHaveText("Retry");
		await messageField(page).fill("and the loops");
		const sent = slot(page, "person-message");
		const before = await sent.count();
		const words = await sent.last().textContent();
		await button(page, "Retry").click();
		await expect(sent).toHaveCount(before + 1);
		// The same words with the same chips; what is being written stays where it is.
		expect((await sent.last().textContent())?.replace(/\d\d:\d\d/g, "")).toBe(
			words?.replace(/\d\d:\d\d/g, ""),
		);
		await expect(messageField(page)).toHaveValue("and the loops");
		// Only the newest turn can be tried again.
		await expect(button(page, "Retry")).toHaveCount(0);
	});

	test("the time is said whole first, and then what of it was waiting; Undo… opens a list and says so", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await expect(slot(page, "turn-summary").first()).toContainText(
			"Worked 24 s",
		);
		await expect(slot(page, "turn-summary").first()).not.toContainText(
			"waited",
		);
		await expect(summary(page)).toContainText(
			"1 min 52 s: worked 1 min 12 s, waited for you 40 s",
		);
		const all = summary(page).locator("li");
		expect(await all.count()).toBeGreaterThan(3);
		// At rest there is only what the person has to know, and a press on the title brings the rest.
		const time = all.filter({ hasText: "1 min 52 s" });
		await expect(time).toBeHidden();
		const title = summary(page).getByRole("heading").getByRole("button");
		await expect(title).toHaveAttribute("aria-expanded", "false");
		await title.click();
		await expect(title).toHaveAttribute("aria-expanded", "true");
		// The figure has its card right above.
		const figure = all.filter({ hasText: "Changed Figure-2" });
		await expect(figure).toBeHidden();
		await expect(all.filter({ visible: true })).toHaveCount(
			(await all.count()) - 1,
		);
		await expect(
			summary(page).getByRole("button", { name: /^Undo/ }),
		).toHaveText("Undo…");
	});

	test("what ran without the limits is counted in the words of the card", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await expect(summary(page)).toContainText(
			"without this session's limits. Studio cannot tell what it read, wrote or reached.",
		);
	});
});

test.describe("the summary says what the turn did, however it ended", () => {
	const items = (page: Page) => summary(page).locator("li");
	const unlimited = (n: number) =>
		n === 1
			? "1 command ran without this session's limits. Studio cannot tell what it read, wrote or reached."
			: `${n} commands ran without this session's limits. Studio cannot tell what they read, wrote or reached.`;
	const deny = async (page: Page) => {
		await settled(page);
		await goAndPress(button(page, "Deny…"));
		await page.keyboard.type("no");
		await page.keyboard.press("Enter");
	};
	const allowed = async (page: Page) => {
		const before = await slot(page, "answer-record").count();
		await settled(page);
		await goAndPress(button(page, "Allow once"));
		await expect(slot(page, "answer-record")).toHaveCount(before + 1);
	};
	const paths: [
		string,
		(page: Page) => Promise<void>,
		RegExp,
		[string, string, string?],
	][] = [
		[
			"one allowed and one denied twice, the second time with the turn",
			async (page) => {
				await allowed(page);
				await deny(page);
				await settled(page);
				await button(page, "Deny and stop").click();
			},
			/^Stopped by you · /,
			[
				"No change seen in the project folder",
				"Ran 2 commands, 1 failed; 2 denied",
				unlimited(1),
			],
		],
		[
			"stopped while a command ran",
			async (page) => {
				await allowed(page);
				await allowed(page);
				await expect(slot(page, "live-line")).toContainText("Running:");
				await messageField(page).press(`${MOD}+.`);
			},
			/^Stopped by you · /,
			[
				"No change seen in the project folder",
				"Ran 2 commands, 1 failed; 1 more stopped",
				unlimited(2),
			],
		],
		[
			"stopped while the first request waited",
			async (page) => button(page, "Stop").click(),
			/^Stopped by you · /,
			[
				"No change seen in the project folder",
				"Ran 1 command, which failed; 1 cancelled",
			],
		],
		[
			"failed after one that was allowed",
			async (page) => {
				await allowed(page);
				await page.evaluate(() => window.shellDev?.end("failed"));
			},
			/^Failed · /,
			[
				"No change seen in the project folder",
				"Ran 2 commands, 1 failed; 1 cancelled",
				unlimited(1),
			],
		],
		[
			"interrupted after one that was allowed",
			async (page) => {
				await allowed(page);
				await page.evaluate(() => window.shellDev?.end("interrupted"));
			},
			/^Interrupted · /,
			[
				"No change seen in the project folder",
				"Ran 2 commands, 1 failed; 1 cancelled",
				unlimited(1),
			],
		],
		[
			"done, with nothing allowed",
			async (page) => {
				await deny(page);
				await deny(page);
			},
			/^Done · /,
			[
				"No change seen in the project folder",
				"Ran 1 command, which failed; 2 denied",
			],
		],
		[
			"done, with both allowed",
			async (page) => {
				await allowed(page);
				await allowed(page);
			},
			/^Done · /,
			["Changed Figure-2 v1 → v2", "Ran 3 commands, 1 failed", unlimited(2)],
		],
	];
	for (const [name, go, title, [changed, ran, free]] of paths)
		test(name, async ({ page }) => {
			await openShell(page, WIDE);
			await go(page);
			await expect(summary(page).getByRole("heading")).toHaveText(title, {
				timeout: 12_000,
			});
			await expect
				// In this order, whichever of them are told at once.
				.poll(async () =>
					(await items(page).allTextContents()).filter((one) =>
						[changed, ran].includes(one),
					),
				)
				.toEqual([changed, ran]);
			await expect(items(page).filter({ hasText: "without this" })).toHaveText(
				free ? [free] : [],
			);
			// Nothing that ran without the limits lets the turn say that it changed nothing.
			if (free)
				await expect(summary(page)).not.toContainText("changed nothing");
		});

	test("under No limits there are none to run without", async ({ page }) => {
		await openShell(page, { ...WIDE, limits: "none" });
		await button(page, "Stop").click();
		await expect(
			items(page).getByText("No change seen in the project folder"),
		).toHaveCount(1);
		await expect(summary(page)).toContainText(
			"3 commands ran without limits. Studio cannot tell what they read, wrote or reached.",
		);
		await expect(summary(page)).not.toContainText("this session's limits");
	});
});

test.describe("the record of a request", () => {
	const record = (page: Page) => slot(page, "answer-record").last();
	const ways: [string, (page: Page) => Promise<void>, RegExp][] = [
		["Allow once", (page) => allow(page), /^You allowed this once · \d/],
		[
			"Allow for this session",
			(page) => allow(page, "Allow for this session"),
			/^You allowed this for the session · \d/,
		],
		[
			"Deny…",
			async (page) => {
				await button(page, "Deny…").click();
				await page.keyboard.type("not in the shared folder");
				await page.keyboard.press("Enter");
			},
			/^You denied this · \d/,
		],
		[
			"Deny and stop",
			(page) => button(page, "Deny and stop").click(),
			/^You denied this · \d/,
		],
		["Stop", (page) => button(page, "Stop").click(), /^Cancelled · \d/],
		[
			"a failure",
			(page) => page.evaluate(() => window.shellDev?.end("failed")),
			/^Not answered · \d/,
		],
	];
	for (const [how, go, said] of ways)
		test(`${how}: it names the command on one line, and opens to all that was asked`, async ({
			page,
		}) => {
			await openShell(page, { ...WIDE, requests: "long" });
			await settled(page);
			const command = await slot(page, "request-card")
				.getByRole("group", { name: "Command" })
				.textContent();
			const reason = await slot(page, "request-card")
				.getByRole("group", { name: "The agent says" })
				.textContent();
			await go(page);
			await expect(record(page)).toContainText(said);
			const line = record(page).getByRole("button");
			await expect(line).toHaveAttribute("aria-expanded", "false");
			// The first line of it, and that it goes on: cut, and not broken.
			await expect(line).toContainText("python - <<'EOF' …");
			expect((await line.boundingBox())?.height).toBeLessThanOrEqual(48);
			// An Enter that comes late is on the record, and opens nothing.
			await record(page).focus();
			await page.keyboard.press("Enter");
			await page.keyboard.press("Space");
			await expect(line).toHaveAttribute("aria-expanded", "false");
			await line.click();
			expect(
				await record(page)
					.getByRole("group", { name: "Command" })
					.textContent(),
			).toBe(command);
			await expect(record(page).locator("dt")).toHaveText([
				"Needs",
				...(how === "Deny…" ? ["Your reason", "In your name"] : []),
				// For how long, and for what: the button has gone by then.
				...(how === "Allow for this session" ? ["Allowed"] : []),
			]);
			await expect(record(page).locator("dl")).toContainText(
				"to run without this session's limits. It can then change any file",
			);
			if (how === "Deny…")
				await expect(record(page).locator("dl")).toContainText(
					"not in the shared folder",
				);
			await expect(record(page)).toContainText("The agent says");
			await expect(record(page)).toContainText(reason ?? "?");
		});

	test("one that is no command has its own subject, and what is hidden in a command is drawn in it too", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, limits: "none" });
		await settled(page);
		await button(page, "Deny and stop").click();
		await expect(record(page)).toContainText("Replace Figure-2 v1");
		await record(page).getByRole("button").click();
		await expect(
			record(page).getByRole("group", { name: "Change" }),
		).toBeVisible();
		await expect(record(page).locator("dt")).toHaveText([
			"Target",
			"Needs",
			"Change",
		]);

		await openShell(page, { ...WIDE, requests: "hiding" });
		await settled(page);
		await button(page, "Deny and stop").click();
		await expect(record(page).getByRole("button")).toContainText("U+202E");
		await record(page).getByRole("button").click();
		expect(await record(page).textContent()).not.toMatch(
			/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/,
		);
		await expect(
			record(page).getByRole("group", { name: "Command" }),
		).toContainText("U+2066");
	});
});

test.describe("a chip of a selection", () => {
	test("its preview says where it is, how long, and which bases", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		const chip = slot(page, "composer-tray").getByRole("button", {
			name: /^Current selection, RNA-001 Stem 3/,
		});
		await expect(chip).toHaveAccessibleDescription(
			/Positions 38–42 and 58–62\. Length 5 pairs, 10 nt\./,
		);
		await page.mouse.move(600, 500);
		await chip.hover();
		const peek = page.locator('[data-slot="peek-card"]');
		await expect(peek).toBeVisible();
		await expect(peek.locator("[data-slot=peek-facts]")).toHaveText(
			"38–42 and 58–62 · 5 pairs, 10 nt",
		);
		await expect(peek).toContainText("GCGAU · AUCGC");
	});

	test('its pin is "Keep this selection", and pressing it changes no width', async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		const chip = slot(page, "composer-tray").locator("[data-slot=ref-chip]");
		const pin = button(page, "Keep this selection");
		const widths = () =>
			chip.evaluate((el) =>
				[el, ...el.querySelectorAll("button")].map((one) => {
					const { x, width } = one.getBoundingClientRect();
					return [x, width].map((n) => Math.round(n * 10) / 10);
				}),
			);
		const before = await widths();
		await pin.click();
		await expect(pin).toHaveAttribute("aria-pressed", "true");
		expect(await widths()).toEqual(before);
	});
});

test.describe("the look", () => {
	for (const theme of THEMES)
		test(`"More", "Less" and "Show" are small quiet buttons and no underlined words, ${theme}`, async ({
			page,
		}) => {
			const quiet = async (at: Locator) => {
				await expect(at).toBeVisible();
				const look = await at.evaluate((el) => {
					const css = getComputedStyle(el);
					return {
						line: css.textDecorationLine,
						fill: css.backgroundColor,
						height: el.getBoundingClientRect().height,
					};
				});
				expect(look.line).toBe("none");
				expect(look.fill).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
				expect(look.height).toBeGreaterThanOrEqual(24);
			};
			await openShell(page, {
				width: 960,
				height: 640,
				theme,
				requests: "long",
			});
			await quiet(button(page, /more lines? /).first());
			await openShell(page, { width: 720, height: 800, theme });
			await quiet(region(page, "strip").getByRole("button", { name: /Show$/ }));
		});

	test("a heading that Studio gives focus to shows it on the edge of its card, and has no box of its own", async ({
		page,
	}) => {
		const ring = (at: Locator) =>
			at.evaluate((el) => {
				const { outlineStyle, outlineWidth, outlineColor } =
					getComputedStyle(el);
				return { outlineStyle, outlineWidth, outlineColor };
			});
		await openShell(page, WIDE);
		const card = slot(page, "request-card");
		const none = await ring(card);
		expect(none.outlineStyle).toBe("none");
		for (let i = 0; i < 6; i++) {
			await page.keyboard.press("F6");
			if (
				await card
					.getByRole("heading")
					.evaluate((el) => el === document.activeElement)
			)
				break;
		}
		await expect(card.getByRole("heading")).toBeFocused();
		expect((await ring(card.getByRole("heading"))).outlineStyle).toBe("none");
		const edge = await ring(card);
		expect(edge).toMatchObject({ outlineStyle: "solid", outlineWidth: "2px" });
		// The same line as on a control that has focus.
		await page.keyboard.press("Tab");
		await expect(card.getByRole("heading")).not.toBeFocused();
		expect((await ring(card)).outlineStyle).toBe("none");
		const control = await page.evaluate(
			() => getComputedStyle(document.activeElement as Element).outlineColor,
		);
		expect(edge.outlineColor).toBe(control);
	});

	test("of a card within a card only the inner one shows it", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await page.keyboard.press(`Shift+${MOD}+R`);
		await settled(page);
		await button(page, "Deny and stop").focus();
		await page.keyboard.press("Enter");
		const end = summary(page).last();
		await end.getByRole("heading").focus();
		await expect(end).toHaveCSS("outline-style", "solid");
		const turn = slot(page, "agent-turn").last();
		await expect(turn).toHaveCSS("outline-style", "none");
		// A turn whose own heading has focus still shows it.
		await turn.getByRole("heading").first().focus();
		await expect(turn).toHaveCSS("outline-style", "solid");
		await expect(end).toHaveCSS("outline-style", "none");
	});

	test("focus that a press moved there draws no ring", async ({ page }) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await toggle(page, "agent").click();
		await region(page, "titlerow")
			.getByRole("button", { name: "Agent finished" })
			.click();
		await expect(summary(page).getByRole("heading")).toBeFocused();
		expect(
			await summary(page).evaluate((el) => getComputedStyle(el).outlineStyle),
		).toBe("none");
	});

	test("the view's chip has its switch and its words and no glyph; the limits and the model have the same chevron", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await expect(slot(page, "view-chip").locator("svg")).toHaveCount(0);
		const chevron = (at: Locator) =>
			at
				.locator("svg")
				.last()
				.evaluate((el) => [
					el.getAttribute("class")?.match(/lucide-chevron-\w+/)?.[0],
					el.getBoundingClientRect().width,
				]);
		const model = await chevron(slot(page, "model"));
		expect(model).toEqual(["lucide-chevron-down", 12]);
		expect(await chevron(limits(page))).toEqual(model);
	});

	test("the canvas and the agent panel each have a heading, a turn has a name, and the canvas's tabs control a tab panel", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent: "finished" });
		await expect(
			region(page, "agent").getByRole("heading", { level: 2 }),
		).toHaveText("Agent panel");
		await expect(
			region(page, "canvas").getByRole("heading", { level: 2 }).first(),
		).toHaveText("Canvas");
		await expect(
			region(page, "agent").getByRole("article", { name: "Agent 1 · turn 2" }),
		).toHaveCount(1);
		for (const article of await region(page, "agent")
			.getByRole("article")
			.all())
			await expect(article).toHaveAccessibleName(/\S/);
		const tab = region(page, "canvas").getByRole("tab", { selected: true });
		const controls = await tab.getAttribute("aria-controls");
		await expect(page.locator(`[id="${controls}"]`)).toHaveAttribute(
			"role",
			"tabpanel",
		);
		await settle(page);
	});
});

test("the summary says no more than is known of an answer that may not have arrived", () => {
	const of = (
		acts: Parameters<typeof turnLines>[0]["acts"],
		mayWrite = false,
	) => {
		const lines = turnLines({
			acts,
			mayWrite,
			changed: [],
			read: [],
			to: "OpenAI",
			worked: 24,
			waited: 0,
		});
		return {
			changed: lines.find(({ id }) => id === "none")?.text,
			ran: lines.find(({ id }) => id === "ran")?.text,
			limits: lines.some(({ id }) => id === "maybe"),
		};
	};
	const seen = "No change seen in the project folder";
	expect(of([{ what: "change", became: "unknown" }])).toEqual({
		changed: seen,
		ran: "1 change may have been made",
		limits: false,
	});
	expect(
		of([
			{ what: "command", became: "done" },
			{ what: "change", became: "unknown" },
		]).ran,
	).toBe("Ran 1 command; 1 change may have been made");
	expect(of([{ what: "job", became: "unknown" }]).ran).toBe(
		"1 job may have been started",
	);
	expect(of([{ what: "cancel", became: "unknown" }]).ran).toBe(
		"1 job may have been cancelled",
	);
	// Within the limits it had them, whether it ran or not.
	expect(of([{ what: "command", became: "unknown" }])).toEqual({
		changed: seen,
		ran: "1 command may have run",
		limits: false,
	});
	expect(
		of([{ what: "command", became: "unknown", unlimited: true }]).limits,
	).toBe(true);
	// Of two it says which of them it is about.
	const two = turnLines({
		acts: [
			{ what: "command", became: "unknown", unlimited: true },
			{ what: "command", became: "unknown" },
		],
		changed: [],
		read: [],
		to: "OpenAI",
		worked: 24,
		waited: 0,
	}).find(({ id }) => id === "maybe");
	expect(renderToStaticMarkup(two?.text)).toContain(
		"1 of the 2 commands that may have run had none of this session",
	);
	// What a command wrote is not known either, whatever its limits: the person's own settings of the runtime can let it go past them.
	expect(of([{ what: "command", became: "stopped" }], true).changed).toBe(
		"No change seen in the project folder",
	);
	expect(of([{ what: "command", became: "stopped" }]).changed).toBe(
		"No change seen in the project folder",
	);
	expect(of([{ what: "command", became: "denied" }]).changed).toBe(
		"This turn changed nothing",
	);
});

test("the summary says how long a turn took only where that is known", () => {
	const time = (known: { worked?: number; waited?: number }) =>
		turnLines({ acts: [], changed: [], read: [], to: "OpenAI", ...known }).find(
			({ id }) => id === "time",
		)?.text;
	expect(time({})).toBeUndefined();
	expect(time({ waited: 40 })).toBeUndefined();
	expect(time({ worked: 24 })).toBe("Worked 24 s");
	expect(time({ worked: 24, waited: 40 })).toBe(
		"1 min 4 s: worked 24 s, waited for you 40 s",
	);
});
