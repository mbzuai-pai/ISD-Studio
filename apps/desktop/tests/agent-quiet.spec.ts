// What the agent panel leaves to its layout, and what it still says (docs/design/design-system.md, section 1, principle 6): words
// went where the layout tells the same, and stay where a person decides or asks "was anything changed?".
import { expect, type Locator, type Page, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TurnSummary } from "../src/design-system/components/Turns";
import {
	type TurnRecord,
	turnLines,
} from "../src/design-system/components/turnLines";
import { LIMITS } from "../src/workspace/agent/words";
import {
	answer,
	card,
	field,
	hears,
	limits,
	open as openLive,
	say,
} from "./live-panel";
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

for (const [agent, says] of [
	["failed", "Failed · 07:12"],
	// With nothing else to tell it is a row, and has it beside how it ended.
	["stopped", "Stopped by you · 07:12 · no change seen"],
] as const)
	test(`a turn that ${agent === "failed" ? "failed" : "was stopped"} says at once whether a change was seen, and one that was done only when it is opened`, async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, agent });
		await expect(summary(page).getByRole("heading")).toHaveText(says);
		const line = summary(page).getByText(
			"No change seen in the project folder",
		);
		await expect(line).toBeVisible({ visible: agent === "failed" });
		await expect(
			summary(page).getByRole("button", { name: "Review" }),
		).toHaveCount(0);
		const done = slot(page, "turn-summary").first();
		await expect(done).toHaveAccessibleName(/^Summary: Done/);
		// Where nothing can have been changed there is nothing to go over.
		await expect(done.getByRole("button", { name: "Review" })).toHaveCount(0);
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
		agent: "finished" as const,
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
	/** It failed after it had changed something: no other end has so many buttons. */
	const failsAt = async (agentWidth: number) => {
		await openShell(page, at(agentWidth));
		await page.evaluate(() => window.shellDev?.end("failed"));
		await expect(summary(page)).toHaveAccessibleName(/^Summary: Failed/);
	};
	for (const width of [370, 440, 455, 470, 485, 500, 520, 640]) {
		await failsAt(width);
		expect(await rows(), `${width}`).toBe(1);
	}
	const undo = summary(page).getByRole("button", { name: "Undo…" });
	await expect(undo).toBeVisible();
	await failsAt(400);
	await expect(undo).toBeHidden();
	const review = summary(page).getByRole("button", { name: "Review" });
	await expect(copy()).toBeVisible();
	await expect(review).toBeVisible();
	expect(await rows()).toBe(1);
	await failsAt(340);
	await expect(copy()).toBeHidden();
	await expect(review).toBeHidden();
	expect(await rows()).toBe(1);
	await summary(page).getByRole("button", { name: "Turn menu" }).click();
	await expect(page.getByRole("menuitem", { name: "Review" })).toBeVisible();
	await page.getByRole("menuitem", { name: "Copy the answer" }).click();
	await expect(page.getByText("Answer copied")).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(
		/^Stem 3 is in 377 of the 412 records\./,
	);
});

test("the end of a turn is one row in a panel of any width, and says less of the hour where it has more to say", async ({
	page,
}) => {
	const at = async (
		agentWidth: number,
		how: { agent: "finished" | "failed" | "stopped" },
	) => {
		await openShell(page, {
			...WIDE,
			...how,
			stored: { [layoutKey("alpha")]: { version: 1, agentWidth } },
		});
		const end = summary(page);
		await expect(end).toBeVisible();
		const box = await end.locator("> div").first().boundingBox();
		return Math.round(box?.height ?? 0);
	};
	const hour = summary(page).getByText(/^ · \d\d:\d\d$/);
	for (const agentWidth of [356, 372, 380, 388, 400, 440]) {
		for (const agent of ["finished", "failed", "stopped"] as const)
			expect(await at(agentWidth, { agent }), `${agent}, ${agentWidth}`).toBe(
				32,
			);
		// The last of them is the one that was stopped. A turn that has no more to say has its hour in any panel.
		if (agentWidth < 400) await expect(hour).toBeHidden();
		else await expect(hour).toBeVisible();
		await expect(
			slot(page, "turn-summary")
				.first()
				.getByText(/^ · \d\d:\d\d$/),
		).toBeVisible();
	}
});

test("a turn that has only to say what it changed is one row, and what it leads to is in its menu", async ({
	page,
}) => {
	const end = summary(page);
	const middle = async (name: string) => {
		const box = await end.getByRole("button", { name }).boundingBox();
		return (box?.y ?? 0) + (box?.height ?? 0) / 2;
	};
	for (const agentWidth of [420, 340]) {
		await openShell(page, {
			...WIDE,
			agent: "stopped",
			stored: { [layoutKey("alpha")]: { version: 1, agentWidth } },
		});
		await expect(end).toHaveAttribute("data-line", "true");
		await expect(end.getByRole("button", { name: "Review" })).toHaveCount(0);
		expect(
			Math.abs((await middle("Stopped by you")) - (await middle("Turn menu"))),
		).toBeLessThan(2);
	}
	// Where no change was seen the menu does not lead there either.
	await end.getByRole("button", { name: "Turn menu" }).click();
	await expect(page.getByRole("menuitem").first()).toBeVisible();
	await expect(page.getByRole("menuitem", { name: "Review" })).toHaveCount(0);
	await page.keyboard.press("Escape");
	await openShell(page, { ...WIDE, agent: "finished" });
	await end.getByRole("button", { name: "Turn menu" }).click();
	await expect(page.getByRole("menuitem", { name: "Review" })).toBeVisible();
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
	await menu.getByRole("menuitem", { name: "Permissions…" }).click();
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
	expect(atRest(reported)).toEqual(["unseen"]);
	expect(atRest({ ...reported, cutShort: true })).toEqual(["unseen"]);
	// Nor does a change that was reported say that it was the only one.
	const changed = [{ name: "a.csv", did: "Changed" }] as const;
	expect(atRest({ ...reported, changed })).toEqual(["changed-a.csv", "unseen"]);
	expect(atRest({ reportedOnly: true, changed })).toEqual(["changed-a.csv"]);
	expect(atRest({ mayWrite: true, changed })).toEqual(["changed-a.csv"]);
	// It is no question of how the turn ended: limits that let no command write hold one that is stopped halfway too.
	const stopped = [{ what: "command", became: "stopped" }] as const;
	for (const cutShort of [false, true])
		expect(
			turnLines({
				acts: stopped,
				changed: [],
				read: [],
				to: "OpenAI",
				reportedOnly: true,
				cutShort,
			})[0],
		).toMatchObject({ isNothing: true, isQuiet: !cutShort });
	// What is told of a tool or of a command without limits says nothing of the others; and by itself it is enough.
	for (const told of [
		{ granted: ["use the network"] },
		{ acts: [{ what: "command", became: "done", unlimited: true }] },
		{ acts: [{ what: "command", became: "unknown", unlimited: true }] },
		{ opened: ["/data"] },
		{ typed: 1 },
		{ unknown: 1 },
		{ tools: ["a tool"] },
	] as const) {
		const all = atRest({ ...reported, ...told, cutShort: true });
		expect(all[0], JSON.stringify(told)).toBe("unseen");
		expect(
			atRest({ reportedOnly: true, ...told, cutShort: true }),
			JSON.stringify(told),
		).toEqual(all.slice(1));
	}
	// What ran is counted once: apart from what ran without the limits only where there is more to count.
	const free = { what: "command", became: "done", unlimited: true } as const;
	const held = { what: "command", became: "done" } as const;
	const ids = (...acts: TurnRecord["acts"]) =>
		turnLines({
			acts,
			changed: [],
			read: [],
			to: "OpenAI",
			reportedOnly: true,
		}).map(({ id }) => id);
	expect(ids(free, free)).toEqual(["limits"]);
	expect(ids(free, held)).toEqual(["ran", "limits"]);
	expect(ids({ ...free, became: "failed" })).toEqual(["ran", "limits"]);
	expect(ids(free, { what: "change", became: "denied" })).toEqual([
		"ran",
		"limits",
	]);
	// An address says nothing of files, nor does an answer; what the command that reached it did to them is told beside it.
	expect(
		atRest({ reportedOnly: true, reached: ["rfam.org"], cutShort: true }),
	).toEqual(["none", "reached"]);
	expect(
		atRest({
			reportedOnly: true,
			acts: [{ what: "question", became: "unknown" }],
		}),
	).toEqual(["ran"]);
	expect(
		atRest({
			reportedOnly: true,
			acts: [{ what: "change", became: "unknown" }],
		}),
	).toEqual(["unseen", "ran"]);
	expect(atRest({ mayWrite: true, typed: 1, cutShort: true })).toEqual([
		"none",
		"typed",
	]);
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
	const linesOf = (record: Partial<TurnRecord>) =>
		turnLines({
			acts: [],
			changed: [],
			read: [],
			to: "OpenAI",
			...record,
		});
	const isNothing = (record: Partial<TurnRecord>) =>
		linesOf(record).some(({ text }) => text === NOTHING);
	const command = { what: "command" } as const;
	expect(isNothing({})).toBe(true);
	// An answer changes no file, whether or not it arrived.
	expect(isNothing({ acts: [{ what: "question", became: "unknown" }] })).toBe(
		true,
	);
	for (const became of ["denied", "cancelled"] as const)
		expect(isNothing({ acts: [{ ...command, became }] }), became).toBe(true);
	// Limits that let a command write nothing are no certainty. There is nothing to go over all the same.
	for (const became of ["done", "failed", "stopped", "left", "lost"] as const) {
		const ran = { acts: [{ ...command, became }] };
		expect(isNothing(ran), became).toBe(false);
		const told = (record: Partial<TurnRecord>) =>
			linesOf({ ...ran, ...record }).find(({ id }) => id === "none");
		expect(told({}), became).toMatchObject({
			text: "No change seen in the project folder",
			isNothing: true,
		});
		expect(told({ reportedOnly: true }), became).toMatchObject({
			text: "No change was reported",
			isNothing: true,
		});
	}
	for (const record of [
		{ mayWrite: true },
		{ acts: [{ ...command, became: "done", unlimited: true } as const] },
		{ acts: [{ ...command, became: "unknown" } as const] },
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
	await page.getByRole("menuitem", { name: "Permissions…" }).click();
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

test("that files may have changed stands beside how the turn ended, and makes no card of it", async ({
	page,
}) => {
	await openLive(page);
	const ended = slot(page, "turn-summary").last();
	const works = async (ends: () => Promise<unknown>) => {
		await say(page, "Work");
		await expect(slot(page, "live-line")).toContainText("sleep 60");
		await ends();
		await expect(slot(page, "live-line")).toHaveCount(0);
		await expect(ended).toHaveAttribute("data-line", "true");
		return ended.getByRole("heading");
	};
	const finishes = () => page.evaluate(() => window.shellDev?.service.finish());
	const stops = () => button(page, "Stop").click();
	// Under these limits no command can, but for the person's own settings: that is told where the person asks.
	await expect(await works(finishes)).toHaveText(/^Done · \d\d:\d\d$/);
	await expect(await works(stops)).toHaveText(
		/^Stopped by you · \d\d:\d\d · no change reported$/,
	);
	const held = ended.getByText(
		"The limits let no command write, unless your own Codex settings allow it",
	);
	await expect(held).toBeHidden();
	await ended.getByRole("button", { name: /^Stopped/ }).click();
	await expect(held).toBeVisible();
	await ended.getByRole("button", { name: "Turn menu" }).click();
	await expect(page.getByRole("menuitem", { name: "Review" })).toHaveCount(0);
	await page.keyboard.press("Escape");
	await limits(page).click();
	await page
		.getByRole("menuitemradio", { name: /^Work in this project/ })
		.click();
	await expect(await works(finishes)).toHaveText(
		/^Done · \d\d:\d\d · files may have changed$/,
	);
	await expect(await works(stops)).toHaveText(
		/^Stopped by you · \d\d:\d\d · files may have changed$/,
	);
	// The longer words leave no room for the hour here: it opens with the rest. The row stays one row.
	const hour = ended.getByText(/^ · \d\d:\d\d$/);
	const inside = ended.getByText(/^Ended at \d\d:\d\d$/);
	await expect(hour).toBeHidden();
	await expect(inside).toBeHidden();
	const row = await ended.locator("> div").first().boundingBox();
	expect(Math.round(row?.height ?? 0)).toBe(32);
	// Whoever asks why that is all there is to say is told when they open it.
	const why = ended.getByText("Studio could not look for changed files");
	await expect(why).toHaveCount(0);
	await page.evaluate(() =>
		window.shellDev?.service.found([], { looked: "none" }),
	);
	await expect(why).toHaveCount(1);
	await expect(why).toBeHidden();
	await ended.getByRole("button", { name: /^Stopped/ }).click();
	await expect(why).toBeVisible();
	await expect(inside).toBeVisible();
});

test("that Studio cannot tell what a command without limits did is a card once, and after that opens with the row", async ({
	page,
}) => {
	await openLive(page);
	const ends = slot(page, "turn-summary");
	const told = /^1 command ran without this session's limits\. Studio cannot/;
	const runs = async (n: number) => {
		// Where the pointer rests an answer that comes under it takes a second press.
		await page.mouse.move(10, 10);
		await say(page, `Run touch ${n}`);
		await answer(page, "Allow once");
		await expect(card(page)).toHaveCount(0);
		await expect(ends).toHaveCount(n);
	};
	await runs(1);
	await expect(ends.last()).not.toHaveAttribute("data-line");
	await expect(ends.last().getByText(told)).toBeVisible();
	const heard = await hears(page);
	await runs(2);
	await expect(ends.last()).toHaveAttribute("data-line", "true");
	await expect(ends.last().getByRole("heading")).toHaveText(
		/^Done · \d\d:\d\d · ran without limits$/,
	);
	await expect(ends.last().getByText(told)).toBeHidden();
	await ends.last().getByRole("button", { name: /^Done/ }).click();
	await expect(ends.last().getByText(told)).toBeVisible();
	// The first one stays as it was.
	await expect(ends.first().getByText(told)).toBeVisible();
	expect((await heard()).join("; ")).toContain(
		"Done. 1 command ran without this session's limits",
	);
});

test("that a command ran without limits has the row to itself, and in a card nothing gives way to it", () => {
	const shown = (because?: string) => {
		const lines = turnLines({
			acts: [
				{ what: "command", became: "done", unlimited: true },
				{ what: "command", became: "done" },
			],
			changed: [],
			mayWrite: true,
			reportedOnly: true,
			before: { unlimited: true },
			read: [],
			to: "OpenAI",
		});
		const html = renderToStaticMarkup(
			createElement(TurnSummary, { ended: "Failed · 07:12", because, lines }),
		);
		const [, title] = /<h4.*?>(.*?)<[/]h4>/.exec(html) ?? [];
		const [atRest, opened] = [...html.matchAll(/<ul.*?<[/]ul>/g)].map(
			([list]) =>
				[...list.matchAll(/<li(.*?)>(.*?)<[/]li>/g)].flatMap(([, is, text]) =>
					is.includes("hidden") || is.includes("data-hour")
						? []
						: [text.replace(/<.*?>/g, "").replaceAll("&#x27;", "'")],
				),
		);
		const lists = opened ? [atRest, opened] : [[], atRest];
		return [title.replace(/<.*?>/g, ""), ...lists];
	};
	const files = "Files may have changed";
	const free =
		"1 command ran without this session's limits. Studio cannot tell what it read, wrote or reached.";
	expect(shown()).toEqual([
		"Failed · 07:12 · ran partly without limits",
		[],
		[files, "Ran 2 commands", free],
	]);
	expect(shown("The model is overloaded.")).toEqual([
		"Failed · 07:12",
		[files, free],
		["Ran 2 commands"],
	]);
});

test("where the words of a row take two lines, its sign stands behind the last of them", async ({
	page,
}) => {
	await openShell(page, {
		...WIDE,
		service: "steer",
		stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 340 } },
	});
	await limits(page).click();
	await page
		.getByRole("menuitemradio", { name: /^Work in this project/ })
		.click();
	await say(page, "Work");
	await expect(slot(page, "live-line")).toContainText("sleep 60");
	await button(page, "Stop").click();
	const title = slot(page, "turn-summary").last().getByRole("heading");
	await expect(title).toHaveText(/files may have changed$/);
	await page.evaluate(() =>
		window.shellDev?.service.found([], { looked: "none" }),
	);
	const row = title.getByRole("button", { name: /^Stopped by you/ });
	await expect(row).toBeVisible();
	expect((await row.boundingBox())?.height).toBeGreaterThan(36);
	// Wherever the words break.
	const apart = await row.evaluate((el) => {
		const apart: string[] = [];
		const sign = el.querySelector("svg");
		const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		const last = document.createRange();
		while (text.nextNode())
			if (text.currentNode.textContent)
				last.selectNodeContents(text.currentNode);
		for (let width = 120; width <= 360; width += 2) {
			el.style.width = `${width}px`;
			const word = last.getBoundingClientRect();
			const at = sign?.getBoundingClientRect() ?? new DOMRect();
			const gap = at.left - word.right;
			const off = (at.top + at.bottom - word.top - word.bottom) / 2;
			if (gap < 3 || gap > 9 || Math.abs(off) > 2)
				apart.push(`${width}: ${gap} beside and ${off} below`);
		}
		return apart;
	});
	expect(apart).toEqual([]);
});

test("a turn's end leaves out what the turn above it tells, and what is copied has it", async ({
	page,
	context,
}) => {
	const inside = async (record: Partial<TurnRecord>) =>
		turnLines({
			acts: [{ what: "command", became: "done" }],
			changed: [],
			read: [],
			to: "OpenAI",
			...record,
		}).flatMap(({ id, isLeftOut }) => (isLeftOut ? [] : [id]));
	// One group says what ran, and two are added up.
	expect(await inside({ groups: 1 })).toEqual(["none"]);
	expect(await inside({ groups: 2 })).toEqual(["none", "ran"]);
	expect(
		await inside({ groups: 1, acts: [{ what: "command", became: "left" }] }),
	).toEqual(["none", "ran"]);
	// Nobody asks how long a short one took, with the waiting; nor what one changed that did nothing.
	expect(await inside({ groups: 1, worked: 9 })).toEqual(["none"]);
	expect(await inside({ groups: 1, worked: 9, waited: 1 })).toEqual([
		"none",
		"time",
	]);
	expect(await inside({ acts: [] })).toEqual([]);
	expect(await inside({ acts: [], cutShort: true })).toEqual(["none"]);
	await openShell(page, { ...WIDE, agent: "finished" });
	const end = summary(page);
	await end.getByRole("button", { name: /^Done/ }).click();
	await expect(end.getByText(/^Read 2 items/)).toBeVisible();
	// The figure has its card right above.
	const figure = end.getByRole("listitem", { includeHidden: true }).filter({
		hasText: "Changed Figure-2 v1 → v2",
	});
	await expect(figure).toHaveCount(1);
	await expect(figure).toBeHidden();
	// What was stopped has its hour in the row or among the rest, and once in what is copied.
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await openShell(page, { ...WIDE, agent: "stopped" });
	await end.getByRole("button", { name: "Turn menu" }).click();
	await page.getByRole("menuitem", { name: "Copy the summary" }).click();
	const copied = await page.evaluate(() => navigator.clipboard.readText());
	expect(copied).toMatch(/^Stopped by you · 07:12\n/);
	expect(copied).toContain("\nNo change seen in the project folder\n");
	expect(copied.match(/07:12/g)).toHaveLength(1);
});

test("of one that failed the turn does not say it as if there had been two", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, agent: "failed" });
	const groups = slot(page, "activity-group");
	await expect(groups.nth(1)).toContainText(
		"Read 2 items; ran 1 command, which failed",
	);
	await expect(groups.nth(2)).toContainText("Ran 1 command, which failed");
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
	// It takes a message while it waits, and that is no answer: Send says where it goes.
	await openLive(page);
	await say(page, "Run touch x");
	await expect(slot(page, "request-card")).toBeVisible();
	await expect(field(page)).toHaveAttribute(
		"placeholder",
		"Answer the request, or write to the agent",
	);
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
		await page.getByRole("menuitem", { name: /^Permissions…/ }).click();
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
