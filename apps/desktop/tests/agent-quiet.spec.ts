// What the agent panel leaves to its layout, and what it still says (docs/design/design-system.md, section 1, principle 6): words
// went where the layout tells the same, and stay where a person decides or asks "was anything changed?".
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	type TurnRecord,
	turnLines,
} from "../src/design-system/components/turnLines";
import { LIMITS } from "../src/workspace/agent/words";
import { field, limits, open as openLive, say } from "./live-panel";
import {
	DEV,
	layoutKey,
	messageField,
	openShell,
	region,
	settle,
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
/** Something in the menu of the page itself, which stands for the service. */
const pageMenu = async (page: Page, name: string) => {
	await page.getByRole("button", { name: /^Project Stand-in/ }).click();
	await page.getByRole("menuitemcheckbox", { name, exact: true }).click();
	await expect(page.getByRole("menu")).toHaveCount(0);
};
const summary = (page: Page) => slot(page, "turn-summary").last();
const NOTHING = "This turn changed nothing";

for (const agent of ["failed", "stopped"] as const)
	test(`a turn that ${agent === "failed" ? "failed" : "was stopped"} says at once that nothing was changed, and offers no Review of nothing`, async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent });
		await expect(summary(page).getByText(NOTHING)).toBeVisible();
		await expect(button(page, "Review")).toHaveCount(0);
		// One that came to its end keeps that for whoever opens it.
		const done = slot(page, "turn-summary").first();
		await expect(done).toHaveAccessibleName(/^Summary: Done/);
		await expect(done.getByText(NOTHING)).toBeHidden();
		await done.getByRole("button", { name: /^Done/ }).click();
		await expect(done.getByText(NOTHING)).toBeVisible();
	});

test("a turn that changed something has Review, and what its row opens comes into sight", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, height: 640, agent: "finished" });
	await expect(button(page, "Review")).toHaveCount(1);
	const time = summary(page).getByText(/^1 min \d+ s: worked/);
	await expect(time).toBeHidden();
	await summary(page).getByRole("button", { name: /^Done/ }).click();
	await expect(time).toBeInViewport({ ratio: 1 });
	// Not behind the message box, which stands over the end of the turns.
	const [line, composer] = [
		await time.boundingBox(),
		await slot(page, "composer").boundingBox(),
	];
	expect((line?.y ?? 0) + (line?.height ?? 0)).toBeLessThanOrEqual(
		composer?.y ?? 0,
	);
});

test("in the narrowest panel a turn's row stays one row, and the menu copies the answer", async ({
	page,
	context,
}) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	const at = (agentWidth: number) => ({
		...WIDE,
		agent: "failed" as const,
		stored: { [layoutKey("alpha")]: { version: 1, agentWidth } },
	});
	const copy = () =>
		summary(page).getByRole("button", { name: "Copy the answer" });
	const rows = () =>
		summary(page)
			.getByRole("button")
			.evaluateAll(
				(all) =>
					new Set(
						all
							.map((el) => el.getBoundingClientRect())
							.filter(({ width }) => width > 0)
							.map(({ y, height }) => Math.round(y + height / 2)),
					).size,
			);
	await openShell(page, at(400));
	await expect(copy()).toBeVisible();
	expect(await rows()).toBe(1);
	await openShell(page, at(340));
	await expect(copy()).toBeHidden();
	expect(await rows()).toBe(1);
	await summary(page).getByRole("button", { name: "Turn menu" }).click();
	await page.getByRole("menuitem", { name: "Copy the answer" }).click();
	await expect(page.getByText("Answer copied")).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
		/^Stem 3 is in 377 of the 412 records\./,
	);
});

test("an empty session shows a question to try, and says nothing that the message box says", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, agent: "idle" });
	await expect(messageField(page)).toHaveAttribute(
		"placeholder",
		"Ask about your data…",
	);
	await expect(
		region(page, "agent").getByText("Ask about your data", { exact: true }),
	).toHaveCount(0);
	const question = button(page, /\?$/);
	const words = (await question.textContent()) ?? "";
	await question.click();
	await expect(messageField(page)).toHaveValue(words);
	await expect(messageField(page)).toBeFocused();
});

test("a turn stands closer to its own end than to the next question", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, agent: "stopped" });
	await settle(page);
	const [prose, done, asked] = await Promise.all([
		slot(page, "agent-turn").first().locator("p").last().boundingBox(),
		slot(page, "turn-summary").first().boundingBox(),
		slot(page, "person-message").nth(1).boundingBox(),
	]);
	if (!prose || !done || !asked) throw new Error("it is not drawn");
	const above = done.y - (prose.y + prose.height);
	const below = asked.y - (done.y + done.height);
	expect(below).toBeGreaterThan(1.5 * above);
});

test("the strip says what is asked, and how many where they are several", async ({
	page,
}) => {
	const strip = page.locator("[data-slot=composer-one-row]");
	const low = { width: 800, height: 600 };
	await openShell(page, low);
	await expect(strip).toContainText("Codex asks to run a command");
	// What the person had asked tells nothing of what is wanted now.
	await expect(strip.locator("[data-slot=asked]")).toHaveCount(0);
	await openShell(page, { ...low, requests: 2 });
	await expect(strip).toContainText("2 requests waiting");
});

test("Permissions says where what the agent reads goes: no command on the network is not nothing sent", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, agent: "idle" });
	await button(page, /^Limits:/).click();
	const menu = page.getByRole("menu");
	await expect(menu.getByText("Commands cannot use the network")).toBeVisible();
	await menu
		.getByRole("menuitem", { name: "Permissions of this session…" })
		.click();
	await expect(
		page.getByRole("dialog", { name: /^Permissions/ }),
	).toContainText("What the agent reads goes to OpenAI.");
});

test("what has to be there first is a link where it is named", async ({
	page,
}) => {
	await openShell(page, {
		...WIDE,
		service: "sessions",
		offers: "not-installed",
	});
	const notice = slot(page, "missing-notice");
	const node = notice.getByRole("button", { name: "Node.js", exact: true });
	await expect(node).toHaveCount(1);
	// Before the command that needs it.
	const isBefore = await notice.evaluate((el) => {
		const [link] = [...el.querySelectorAll("button, a")].filter(
			({ textContent }) => textContent === "Node.js",
		);
		const command = el.querySelector("code");
		return !!(
			link &&
			command &&
			link.compareDocumentPosition(command) & Node.DOCUMENT_POSITION_FOLLOWING
		);
	});
	expect(isBefore).toBe(true);
});

/** The lines of a turn's summary that are told without a press, by their names. */
const atRest = (record: Partial<TurnRecord>) =>
	turnLines({
		acts: [{ what: "command", became: "done" }],
		changed: [],
		read: ["a.csv"],
		to: "OpenAI",
		worked: 3,
		...record,
	})
		.filter(({ isQuiet }) => !isQuiet)
		.map(({ id }) => id);

test("a turn's row tells at rest what may go on or was changed, and what it did besides only when it is opened", async ({
	page,
}) => {
	expect(atRest({})).toEqual([]);
	for (const became of ["left", "lost", "unknown"] as const)
		expect(atRest({ acts: [{ what: "command", became }] }), became).toEqual([
			"ran",
		]);
	expect(atRest({ changed: [{ name: "a.csv", did: "Changed" }] })).toEqual([
		"changed-a.csv",
	]);
	// What has versions has a card of its own above.
	expect(atRest({ changed: [{ name: "Map", from: "v1", to: "v2" }] })).toEqual(
		[],
	);
	// Only the runtime could have told of a change, and a command ran that could have made one.
	const reported = { reportedOnly: true, mayWrite: true };
	expect(atRest(reported)).toEqual(["none"]);
	expect(atRest({ ...reported, mayWrite: false })).toEqual([]);
	await openShell(page, { ...WIDE, agent: "finished" });
	// The one before it has nothing to tell, and is no card but a line.
	await expect(slot(page, "turn-summary").first()).toHaveAttribute(
		"data-line",
		"true",
	);
	await expect(summary(page)).not.toHaveAttribute("data-line");
	const read = summary(page).getByText(/^Read 2 items/);
	await expect(read).toBeHidden();
	await expect(
		summary(page).getByText(/^1 command ran without this session's limits/),
	).toBeVisible();
	await summary(page).getByRole("button", { name: /^Done/ }).click();
	await expect(read).toBeVisible();
});

test("a turn is said to have changed nothing only where nothing ran that could have", () => {
	const isNothing = (record: Partial<TurnRecord>) =>
		turnLines({
			acts: [],
			changed: [],
			read: [],
			to: "OpenAI",
			...record,
		}).some((line) => line.isNothing);
	const command = { what: "command" } as const;
	expect(isNothing({ acts: [{ ...command, became: "done" }] })).toBe(true);
	for (const record of [
		{ mayWrite: true },
		{ acts: [{ ...command, became: "done", unlimited: true } as const] },
		...(["stopped", "left", "lost", "unknown"] as const).map((became) => ({
			acts: [{ ...command, became }],
		})),
		{ granted: ["use the network"] },
		{ opened: ["/data"] },
		{ reached: ["rfam.org"] },
		{ typed: 1 },
		{ unknown: 1 },
		{ changed: [{ name: "a.csv", did: "Created" } as const] },
		{ tools: ["a tool"] },
	])
		expect(isNothing(record), JSON.stringify(record)).toBe(false);
});

test("a figure's card says which version is there now and which was before, and not whose turn it stands in", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, agent: "finished" });
	await expect(slot(page, "artifact-card")).toHaveText(
		/^Figure-2\s*v1 → v2\s*Open Figure-2$/,
	);
});

test("the first words say what is read outside the project, and all of it stands open once there are no limits", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, agent: "idle" });
	const notice = slot(page, "first-message-notice");
	await expect(notice.getByText(/reads files outside it too\./)).toBeVisible();
	const own =
		"Your own Codex settings can let the agent do more without asking.";
	const all = notice.getByRole("button", { name: /^All it can do/ });
	await expect(all).toHaveAttribute("aria-expanded", "false");
	await expect(notice.getByText(own)).toBeHidden();
	// Permissions tells of these settings as well.
	await button(page, /^Limits:/).click();
	await page
		.getByRole("menuitem", { name: "Permissions of this session…" })
		.click();
	const permissions = page.getByRole("dialog", { name: /^Permissions/ });
	await expect(permissions).toContainText(own);
	await page.keyboard.press("Escape");
	await expect(permissions).toHaveCount(0);
	await pageMenu(page, "No limits");
	await expect(all).toHaveAttribute("aria-expanded", "true");
	await expect(notice.getByText(own)).toBeVisible();
});

test.describe("with a finger", () => {
	test.use({ hasTouch: true, isMobile: true });
	test("what the answers allow stands over them, since a finger comes to none before it presses", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await expect(slot(page, "answers-say")).toHaveText(/\S/, {
			useInnerText: true,
		});
	});
});

test("with the pointer nothing stands over the answers until it is on one", async ({
	page,
}) => {
	await openShell(page, WIDE);
	const says = slot(page, "answers-say");
	await expect(says).toHaveText("", { useInnerText: true });
	await button(page, /^Allow once/).hover();
	await expect(says).toHaveText(/\S/, { useInnerText: true });
});

test("that no change was reported stands under a turn that could have made one, and makes no card of it", async ({
	page,
}) => {
	await openLive(page);
	await limits(page).click();
	await page
		.getByRole("menuitemradio", { name: /^Work in this project/ })
		.click();
	await say(page, "Work");
	await expect(slot(page, "live-line")).toContainText("sleep 60");
	await page.evaluate(() => window.shellDev?.service.finish());
	const done = slot(page, "turn-summary").last();
	await expect(done).toContainText("Done");
	await expect(
		done.getByText("No change to a file was reported"),
	).toBeVisible();
	await expect(done).toHaveAttribute("data-line", "true");
});

test("the narrowest panel has Undo in the turn's menu, so that its buttons stay in one row", async ({
	page,
}) => {
	const at = (agentWidth: number) => ({
		...WIDE,
		agent: "finished" as const,
		stored: { [layoutKey("alpha")]: { version: 1, agentWidth } },
	});
	const undo = () =>
		summary(page).getByRole("button", { name: "Undo…", exact: true });
	const isOneRow = async () => {
		const all = await summary(page)
			.locator("[data-card-heading], button:visible")
			.evaluateAll((some) =>
				some.map((one) => {
					const { y, height } = one.getBoundingClientRect();
					return y + height / 2;
				}),
			);
		return Math.max(...all) - Math.min(...all) < 4;
	};
	await openShell(page, at(400));
	await expect(undo()).toBeVisible();
	expect(await isOneRow()).toBe(true);
	await openShell(page, at(340));
	await expect(button(page, "Review")).toBeVisible();
	await expect(undo()).toBeHidden();
	expect(await isOneRow()).toBe(true);
	await summary(page).getByRole("button", { name: "Turn menu" }).click();
	await expect(page.getByRole("menuitem", { name: "Undo…" })).toBeVisible();
});

test("the message box says to answer first only where what is written waits for that", async ({
	page,
}) => {
	const FIRST = "Answer first, or write for later";
	const INTO = "Goes to the agent while it works";
	const send = () => button(page, "Send");
	// Nothing goes to the agent before its turn ends.
	await openLive(page, "queue");
	await say(page, "Run touch x");
	await expect(slot(page, "request-card")).toBeVisible();
	await expect(field(page)).toHaveAttribute("placeholder", FIRST);
	// It takes a message while it waits: the box says what Send says.
	await openLive(page);
	await say(page, "Run touch x");
	await expect(slot(page, "request-card")).toBeVisible();
	await expect(field(page)).toHaveAttribute("placeholder", INTO);
	await field(page).fill("And the stems");
	await expect(send()).toHaveAccessibleDescription(new RegExp(INTO));
	// Studio's own question holds nobody up.
	await openLive(page);
	await say(page, "Own Figure-2");
	await expect(slot(page, "request-card")).toContainText("Studio asks before");
	await expect(field(page)).not.toHaveAttribute("placeholder", FIRST);
	await button(page, "Stop").click();
	await expect(slot(page, "turn-summary").last()).toContainText("Stopped");
	await expect(field(page)).toHaveAttribute(
		"placeholder",
		"Ask about your data…",
	);
});

for (const [width, height] of [
	[900, 640],
	[1360, 640],
	[1360, 520],
] as const)
	test(`where the buttons have no room for it, the place over them says that the session's answer has no limits, at ${width} × ${height}`, async ({
		page,
	}) => {
		await openShell(page, { width, height, requests: "long" });
		const says = slot(page, "answers-say");
		const session = button(page, /^Allow for this session/);
		await expect(session).toBeVisible();
		await expect(session.locator("[data-slot=answer-holds]")).toBeHidden();
		await expect(says).toContainText("without limits", { useInnerText: true });
		await session.focus();
		await expect(says).toContainText("without limits", { useInnerText: true });
	});

test("a request for several wider limits says on the card how to allow only a part", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, requests: "permissions" });
	await expect(
		slot(page, "request-card").getByText(
			/To allow only a part, deny it and say which/,
		),
	).toBeVisible();
});

test("with the view off it is said that what is attached goes all the same, for as long as anything is", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, agent: "idle" });
	const composer = slot(page, "composer");
	/** What Permissions says under the switch, as the switch's own peek does. */
	const says = async () => {
		await button(page, /^Limits:/).click();
		await page
			.getByRole("menuitem", { name: /^Permissions of this session/ })
			.click();
		const list = page.getByRole("dialog", { name: /^Permissions/ });
		await expect(list).toBeVisible();
		const text = (await list.textContent()) ?? "";
		await page.keyboard.press("Escape");
		await expect(list).toHaveCount(0);
		return text;
	};
	expect(await says()).toMatch(
		/The agent can read what is open in your \d tabs, and what you have selected\./,
	);
	await composer.getByRole("switch", { name: "Agent sees your view" }).click();
	const cannot = "The agent cannot see your tabs or what you have selected.";
	const all = "What is attached goes with this message all the same.";
	expect(await says()).toContain(`${cannot} ${all}`);
	await composer.getByRole("button", { name: /^Remove / }).click();
	const without = await says();
	expect(without).toContain(cannot);
	expect(without).not.toContain(all);
});

test("before the first message one part of what there is to know is open at a time", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, service: "sessions" });
	const notice = slot(page, "first-message-notice");
	const parts = notice.locator(
		'button[aria-controls$="-all"], button[aria-controls$="-terms"]',
	);
	await expect(parts).toHaveCount(2);
	const open = () =>
		notice.evaluate((el) =>
			[...el.querySelectorAll('[id$="-all"], [id$="-terms"]')].map((one) =>
				one.checkVisibility(),
			),
		);
	expect(await open()).toEqual([false, false]);
	for (const [at, is] of [
		[0, [true, false]],
		[1, [false, true]],
		[1, [false, false]],
	] as const) {
		await parts.nth(at).click();
		expect(await open()).toEqual(is);
	}
});

test("the first words of the two strictest limits say that commands run and files are read without asking", () => {
	const first = (id: string) => LIMITS.find((one) => one.id === id)?.first;
	const both =
		"Without asking, it runs commands and reads files, outside this project too.";
	expect(first("read-only")).toBe(`${both} It changes nothing.`);
	expect(first("ask")).toBe(`${both} It asks before it changes a file.`);
});

test("a request that is no command is told by the session's name, wherever the person is", async ({
	page,
}) => {
	await openLive(page);
	await say(page, "Own Figure-2");
	await expect(slot(page, "request-card")).toContainText(
		"Studio asks before Codex",
	);
	const said = page.locator("[data-slot=announcer]");
	await expect(said).toContainText("Studio asks before Agent 1");
	await expect(said).not.toContainText("Codex");
});
