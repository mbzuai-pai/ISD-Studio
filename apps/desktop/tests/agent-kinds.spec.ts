// The card of each kind of request that is no command to start, at /?shell (docs/design/workspace-interaction.md, section 4,
// "Other kinds of request"). What a card says of each kind is held by agent-card.spec.ts; here is what a person sees of it.
import { expect, type Page, test } from "@playwright/test";
import { hold } from "./clock";
import {
	DEV,
	KINDS,
	type OpenOptions,
	openShell,
	region,
	THEMES,
} from "./shell-page";

test.use({ baseURL: DEV });
test.describe.configure({ mode: "parallel" });

type Kind = keyof typeof KINDS;
const WIDE = { width: 1360, height: 860 };
const slot = (page: Page, name: string) =>
	region(page, "agent").locator(`[data-slot="${name}"]`);
const card = (page: Page) => slot(page, "request-card");
const open = (page: Page, kind: Kind, more: Partial<OpenOptions> = {}) =>
	openShell(page, { ...WIDE, requests: kind, ...more });
/** The answers can be given. */
const live = (page: Page) =>
	expect(card(page)).not.toHaveAttribute("data-settling", { timeout: 5000 });
const answers = (page: Page) =>
	card(page).getByRole("group", { name: "Answers" }).getByRole("button");

const FOUR = ["Allow once", "Allow for this session", "Deny…", "Deny and stop"];
const TAKES: Record<Kind, readonly string[]> = {
	files: FOUR,
	folder: ["Allow the whole folder", "Deny…", "Deny and stop"],
	rerun: FOUR,
	part: FOUR,
	input: FOUR.filter((_, i) => i !== 1),
	address: FOUR,
	permissions: ["Allow for this turn", "Deny…", "Deny and stop"],
	tool: FOUR,
	question: ["Write an answer", "Stop the turn"],
	other: ["Allow", "Deny…", "Deny and stop"],
};
/** What an answer covers that lasts longer than this once, under its name. */
const HOLDS: Record<Kind, readonly string[]> = {
	files: ["these 2 files, any change"],
	folder: ["this session, no Revoke"],
	rerun: ["this command, every time"],
	part: ["this part, every time"],
	input: [],
	address: ["from any command"],
	permissions: ["every command"],
	tool: ["this tool, any input"],
	question: [],
	other: [],
};

for (const kind of Object.keys(KINDS) as Kind[])
	for (const size of [WIDE, { width: 640, height: 480 }])
		test(`${kind}: the answers that it takes are in view, whole, at ${size.width} × ${size.height}`, async ({
			page,
		}) => {
			await open(page, kind, size);
			// Below 868 px the canvas is what is shown.
			const show = page.getByRole("button", { name: "Show", exact: true });
			if (size.width < 868) await show.click();
			// What stands for the session says so once the person is at its button, and nothing says it before.
			await page.mouse.move(10, 10);
			// In a low window the answers have no room to say what they hold: there it is told at once, where the card does not say it.
			// The card of a question has all its room there too.
			const said = expect(slot(page, "answers-say"));
			if (size.height > 600 || ["permissions", "question"].includes(kind))
				await said.toHaveText("", { useInnerText: true });
			else await said.not.toHaveText("", { useInnerText: true });
			await live(page);
			await expect(answers(page)).toHaveCount(TAKES[kind].length);
			for (const [i, name] of TAKES[kind].entries())
				await expect(answers(page).nth(i)).toHaveAccessibleName(name);
			await expect(slot(page, "answer-holds")).toHaveText([...HOLDS[kind]]);
			// One row each, where there is height for them; and no answer is higher than another.
			for (const words of await slot(page, "answer-holds").all())
				expect((await words.boundingBox())?.height ?? 0).toBeLessThan(17);
			const heights = await answers(page).evaluateAll((all) =>
				all.map((el) => el.getBoundingClientRect().height),
			);
			expect(new Set(heights).size).toBe(1);
			for (const button of await answers(page).all())
				await expect(button).toBeInViewport({ ratio: 1 });
			// No word on a button or over the answers is cut.
			const cut = await card(page).evaluate((el) =>
				[
					...el.querySelectorAll<HTMLElement>(
						"[data-answer], [data-slot=answers-say]",
					),
				]
					.filter(
						(one) =>
							one.scrollWidth > one.clientWidth ||
							one.scrollHeight > one.clientHeight,
					)
					.map(({ textContent }) => textContent),
			);
			expect(cut).toEqual([]);
			if (TAKES[kind].includes("Allow for this session")) {
				await answers(page).filter({ hasText: "for this session" }).focus();
				await expect(slot(page, "answers-say")).toContainText(
					"“For this session”:",
				);
			}
		});

for (const theme of THEMES)
	test(`files: what comes and what goes stands on a ground of its own, from edge to edge (${theme})`, async ({
		page,
	}) => {
		await open(page, "files", { theme });
		const change = card(page).getByRole("group", { name: "Change" });
		const lines = await change.evaluate((box) => {
			const { left, right } = box.getBoundingClientRect();
			return [...box.querySelectorAll<HTMLElement>("[data-sign]")].map((el) => {
				const at = el.getBoundingClientRect();
				return {
					text: el.textContent,
					ground: getComputedStyle(el).backgroundColor,
					whole: Math.abs(at.left - left) < 1 && Math.abs(at.right - right) < 1,
				};
			});
		});
		const [at, goes, comes] = lines;
		expect(at.text).toBe("Line 1");
		// The sign stands there too: the ground is never all there is.
		expect(goes.text).toBe("-purine,48");
		expect(comes.text).toBe("+purine,47");
		expect(new Set([at.ground, goes.ground, comes.ground]).size).toBe(3);
		for (const { text, ground, whole } of lines) {
			expect(whole, `${text} goes from edge to edge`).toBe(true);
			if (text?.startsWith("+")) expect(ground).toBe(comes.ground);
		}
	});

test("files: how many lines come and go is told in words", async ({ page }) => {
	await open(page, "files");
	const change = card(page).getByRole("group", { name: "Change" });
	await expect(change).toContainText("families.csv 2 lines added, 1 removed");
	// A new file comes as what stands in it: the lines of a list are none that go.
	await expect(change).toContainText("README.md new file · 4 lines added");
	await expect(
		change.locator("[data-sign]", { hasText: "One record was" }),
	).toHaveText("+- One record was in the wrong family.");
	await expect(
		change.locator("[data-sign='-']", { hasText: "One record was" }),
	).toHaveCount(0);
	await live(page);
	await answers(page).first().click();
	// The row of the turn names the change and does not call it a command.
	await expect(slot(page, "live-line")).toContainText(
		"Changing /data/shared/families.csv",
	);
	const record = slot(page, "answer-record");
	await record.getByRole("button").click();
	await expect(record.locator("[data-sign]")).toHaveCount(8);
});

test("a tool that is used is not said to run", async ({ page }) => {
	await open(page, "tool");
	await live(page);
	await answers(page).first().click();
	await expect(slot(page, "live-line")).toContainText(
		"Using zotero: add_items",
	);
});

/** What stands of a request once it was answered: its record, the button of the limits, their menu, their list, and the summary. */
const after = async (page: Page, answer: string) => {
	await live(page);
	await answers(page).filter({ hasText: answer }).click();
	const record = slot(page, "answer-record").last();
	await expect(record).toBeVisible();
	const limits = region(page, "agent").getByRole("button", {
		name: /^Limits:/,
	});
	const name = await limits.getAttribute("aria-label");
	await limits.click();
	const network = await page
		.getByRole("menu")
		.getByText(/^Commands can/)
		.textContent();
	await page.getByRole("menuitem", { name: "Permissions…" }).click();
	const list = page.getByRole("dialog", { name: /^Permissions/ });
	await expect(list).toBeVisible();
	return { record, name, network, list };
};

for (const [kind, network, shown, covers] of [
	[
		"files",
		"Commands cannot use the network",
		"/data/shared/families.csv",
		"Any later change to these 2 files, until you close the session or quit Studio.",
	],
	[
		"address",
		"Commands cannot use the network, except where you allowed it",
		"files.rcsb.org",
		"This address, from any command, until you close the session or quit Studio.",
	],
	[
		"tool",
		"Commands cannot use the network",
		"zotero: add_items",
		"This tool, with any input, until you close the session or quit Studio.",
	],
	[
		"rerun",
		"Commands cannot use the network, except where you allowed it",
		"curl -O https://rfam.org/family/RF00167/alignment",
		"Exactly this command, started in data, in the project folder, each time without this session's limits, until you close the session or quit Studio.",
	],
] as const)
	test(`${kind}: what is allowed for the session is listed as what it is`, async ({
		page,
	}) => {
		await open(page, kind);
		const seen = await after(page, "Allow for this session");
		expect(seen.name).toContain("1 exception");
		expect(seen.network).toBe(network);
		await expect(seen.list).toContainText(shown);
		await expect(seen.list).toContainText(covers);
		if (kind !== "rerun")
			await expect(seen.list).not.toContainText("Exactly this command");
	});

test("permissions: what every command may do until the turn ends is told while it lasts, and in what became of the turn", async ({
	page,
}) => {
	await open(page, "permissions");
	const { record, name, network, list } = await after(
		page,
		"Allow for this turn",
	);
	// All of it, and not its first line.
	await expect(record).toContainText(
		"Use the network · Write anywhere in /data/shared",
	);
	expect(name).toContain("1 exception");
	expect(network).toBe("Commands can use the network until this turn ends");
	const turn = list.locator("[data-slot=until-turn-ends]");
	await expect(turn).toContainText("Use the network");
	await expect(turn).toContainText("Write anywhere in /data/shared");
	await expect(turn).toContainText("To end it now, stop the turn.");
	await expect(list).toContainText(
		"Its commands can use the network until this turn ends.",
	);
	const summary = slot(page, "turn-summary").last();
	await expect(summary).toContainText(
		"You let every command use the network and write anywhere in /data/shared.",
		{ timeout: 10_000 },
	);
	// With the turn it is over.
	await expect(turn).toHaveCount(0);
	await expect(list).toContainText("Its commands cannot use the network.");
});

test("question: whoever stops the turn for it goes on in the message field, which says what for", async ({
	page,
}) => {
	await open(page, "question");
	await live(page);
	await answers(page).last().click();
	const field = message(page);
	await expect(field).toBeFocused();
	await expect(field).toHaveAttribute(
		"placeholder",
		"Write your answer to the question…",
	);
	await page.keyboard.type("The longer one.");
	await page.keyboard.press("Enter");
	await expect(field).not.toHaveAttribute("placeholder", /your answer/);
});

test("question: an Enter too many on its button does not send what stands in the message box", async ({
	page,
}) => {
	await open(page, "question");
	await live(page);
	const draft = "half a thought that is not";
	await message(page).fill(draft);
	const before = await slot(page, "person-message").count();
	await answers(page).last().focus();
	await page.keyboard.press("Enter");
	await expect(message(page)).toBeFocused();
	for (let n = 0; n < 3; n++) {
		await page.keyboard.press("Enter");
		await page.waitForTimeout(120);
	}
	await expect(message(page)).toHaveValue(draft);
	await expect(slot(page, "person-message")).toHaveCount(before);
	// Whoever goes on writing sends at once.
	await page.keyboard.type(" yet");
	await page.keyboard.press("Enter");
	await expect(slot(page, "person-message")).toHaveCount(before + 1);
	await expect(slot(page, "person-message").last()).toContainText(
		`${draft} yet`,
	);
});

test("question: neither does one on the button that leads to the message box, pressed twice or held", async ({
	page,
}) => {
	await open(page, "question");
	await live(page);
	const draft = "half a thought that is not";
	await message(page).fill(draft);
	const before = await slot(page, "person-message").count();
	const leads = answers(page).first();
	for (const again of [
		async () => {
			await page.waitForTimeout(120);
			await page.keyboard.press("Enter");
		},
		async () => {
			// The first is the press itself, and the others come while it is held.
			await page.keyboard.down("Enter");
			for (let n = 0; n < 12; n++) {
				await page.waitForTimeout(80);
				await page.keyboard.down("Enter");
			}
			await page.keyboard.up("Enter");
		},
	]) {
		await leads.focus();
		await page.keyboard.press("Enter");
		await expect(message(page)).toBeFocused();
		await again();
		await expect(message(page)).toHaveValue(draft);
		await expect(slot(page, "person-message")).toHaveCount(before);
		await expect(card(page)).toHaveCount(1);
	}
	// They know what they write: it goes out with the first Enter that is meant.
	await page.waitForTimeout(700);
	await page.keyboard.press("Enter");
	await expect(slot(page, "person-message").last()).toContainText(draft);
});

/**
 * A question that has just come into view, by a clock that stands: what is written counts from a second after that, and on a slow
 * machine the second is over before the page has opened.
 */
const justCome = async (page: Page) => {
	await page.clock.install();
	await openShell(page, { ...WIDE, requests: "then-question" });
	await live(page);
	await hold(page);
	await card(page).getByRole("button", { name: "Next request" }).click();
	await expect(card(page)).toContainText("asks a question");
};

test("question: a message that was begun before it came is not taken for its answer unasked", async ({
	page,
}) => {
	await justCome(page);
	const send = region(page, "agent").getByRole("button", { name: "Send" });
	const told = slot(page, "composer-lines").getByText(
		"Not sent: the agent asks a question. Send again to answer it with this, which ends the turn.",
	);
	const waits = async (draft: string) => {
		await expect(message(page)).toHaveValue(draft);
		await expect(told).toBeVisible();
		await expect(card(page)).toHaveCount(1);
		await expect(slot(page, "answer-record")).toHaveCount(0);
	};
	// The question has just come: whoever sends now had begun before, or cannot have read it.
	const draft = "also make the labels larger";
	await message(page).fill(draft);
	await page.keyboard.press("Enter");
	await waits(draft);
	// Neither does the second Enter of a double one, nor a click right after it.
	await page.keyboard.press("Enter");
	await send.click();
	await waits(draft);
	// Without the message there is nothing more to say of it, and one that is written now is an answer.
	await message(page).fill("");
	await expect(told).toHaveCount(0);
	await page.clock.runFor(1100);
	await message(page).fill("RNA-118.");
	await page.keyboard.press("Enter");
	await page.clock.resume();
	const record = slot(page, "answer-record");
	await expect(
		record.filter({ hasText: "You answered with your next message" }),
	).toHaveCount(1);
	await expect(slot(page, "person-message").last()).toContainText("RNA-118.");
});

test("question: a message that waited in its box as the question came goes out only after they were told, however long that is ago", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, requests: "then-question" });
	await live(page);
	const draft = "also make the labels larger";
	await message(page).fill(draft);
	await answers(page).first().click();
	await expect(card(page)).toContainText("asks a question");
	await live(page);
	await message(page).press("Enter");
	await expect(slot(page, "composer-lines")).toContainText("Not sent:");
	await expect(message(page)).toHaveValue(draft);
	await expect(card(page)).toHaveCount(1);
	// It is said in no more than one place, and heard by who does not look.
	await expect(page.getByRole("status")).toContainText(["Not sent:"]);
	await page.waitForTimeout(1100);
	await message(page).press("Enter");
	await expect(slot(page, "answer-record").last()).toContainText(
		"You answered with your next message",
	);
});

test("question: whoever sends it again after they were told answers with it", async ({
	page,
}) => {
	await justCome(page);
	await message(page).fill("RNA-118.");
	await page.keyboard.press("Enter");
	await expect(slot(page, "composer-lines")).toContainText("Not sent:");
	await page.clock.runFor(1100);
	await page.keyboard.press("Enter");
	await page.clock.resume();
	const record = slot(page, "answer-record");
	await expect(
		record.filter({ hasText: "You answered with your next message" }),
	).toHaveCount(1);
	await expect(slot(page, "composer-lines")).toHaveCount(0);
});

test("question: an Enter right after something was written sends it, however it was written", async ({
	page,
}) => {
	await open(page, "question");
	await live(page);
	await answers(page).last().click();
	await expect(message(page)).toBeFocused();
	// No key is pressed for this.
	await page.keyboard.insertText("RNA-118.");
	await page.keyboard.press("Enter");
	await expect(slot(page, "person-message").last()).toContainText("RNA-118.");
});

test("question: the Stop of the turn leaves the same place to answer it", async ({
	page,
}) => {
	await open(page, "question");
	await live(page);
	await region(page, "agent")
		.getByRole("button", { name: "Stop" })
		.last()
		.click();
	await expect(card(page)).toHaveCount(0);
	await expect(message(page)).toHaveAttribute(
		"placeholder",
		"Write your answer to the question…",
	);
});

test("folder: in the smallest window too its name is in sight before anybody allows it", async ({
	page,
}) => {
	await open(page, "folder", { width: 640, height: 480 });
	await page.getByRole("button", { name: "Show", exact: true }).click();
	const says = slot(page, "answers-say");
	await page.mouse.move(10, 10);
	for (const at of ["at rest", "on the answer"]) {
		if (at === "on the answer") await answers(page).first().hover();
		await expect(says).toContainText(
			"Until this session closes the agent can change and delete anything in “/data/shared”. There is no Revoke.",
			{ useInnerText: true },
		);
		await expect(says).toBeInViewport({ ratio: 1 });
	}
});

test("folder: what a change opens for writing is told before, and stays in the permissions", async ({
	page,
}) => {
	await open(page, "folder");
	await live(page);
	// Before anybody is at an answer: among the facts, and in the words of the answer.
	await expect(card(page)).toContainText(
		"all of /data/shared. The agent can then change and delete anything there without asking.",
	);
	await expect(slot(page, "answer-holds").first()).toHaveText(
		"this session, no Revoke",
	);
	// The one answer that allows it is not called "once", and is no larger than those that do not.
	const allows = answers(page).first();
	await expect(allows).toHaveAccessibleName(/^Allow the whole folder/);
	const [wide, half] = await Promise.all(
		[allows, answers(page).last()].map((one) => one.boundingBox()),
	);
	expect(wide?.width).toBeCloseTo(half?.width ?? 0, 0);
	await allows.click();
	await expect(slot(page, "answer-record").last()).toContainText(
		"You allowed this and any change in the folder",
	);
	await page.locator("[data-slot=preset]").click();
	await page.getByRole("menuitem", { name: /1 exception$/ }).click();
	const until = page.locator("[data-slot=until-closed]");
	await expect(until).toContainText("Write anywhere in /data/shared");
	await expect(until).toContainText(
		"There is no Revoke for it: it ends when the session closes.",
	);
});

const message = (page: Page) =>
	region(page, "agent").getByRole("textbox", { name: /^Message to/ });

test("question: the message box answers it at once, and the answer is not held back until the agent is done", async ({
	page,
}) => {
	await open(page, "question");
	// It can be written at once: leading to the message box answers nothing.
	await answers(page).first().click();
	const field = message(page);
	await expect(field).toBeFocused();
	await expect(field).toHaveAttribute("placeholder", /^Write your answer/);
	await page.keyboard.type("RNA-118, the longer one.");
	await expect(
		region(page, "agent").getByRole("button", { name: "Send" }),
	).toHaveAccessibleDescription("Send your answer. It ends this turn.");
	await page.keyboard.press("Enter");
	await expect(card(page)).toHaveCount(0);
	const sent = slot(page, "person-message").last();
	await expect(sent).toContainText("RNA-118, the longer one.");
	await expect(sent).toHaveAttribute("data-state", "sent");
	await expect(slot(page, "answer-record")).toContainText(
		"You answered with your next message",
	);
	// Nobody stopped it, and nothing is left unanswered.
	const ended = slot(page, "turn-summary").last();
	await expect(ended).toHaveAccessibleName(/^Summary: Ended with your answer/);
	await expect(ended).toHaveAttribute("data-line", "true");
	await expect(ended).not.toContainText("not answered");
	// The agent goes on with it, in a turn of its own.
	await expect(slot(page, "live-line")).toContainText("Running");
	await expect(field).toHaveValue("");
	await expect(field).toBeFocused();
	await expect(field).not.toHaveAttribute("placeholder", /your answer/);
});

test("question: while the agent takes its time to stop, the answer stands there on its way, and goes out once", async ({
	page,
}) => {
	await open(page, "question", { stop: "slow" });
	await live(page);
	await message(page).fill("RNA-118.");
	await page.keyboard.press("Enter");
	const mine = slot(page, "person-message").filter({ hasText: "RNA-118." });
	await expect(mine).toHaveAttribute("data-state", "sending");
	await expect(mine).toContainText("Sending…");
	await expect(message(page)).not.toHaveAttribute("placeholder", /your answer/);
	// What is written meanwhile is another message, and stays where it is.
	await page.keyboard.type("And one more thing");
	await expect(mine).toHaveAttribute("data-state", "sent", { timeout: 15_000 });
	await expect(mine).toHaveCount(1);
	await expect(message(page)).toHaveValue("And one more thing");
});

test("question: a message for later is held as ever while another request is the one that is shown", async ({
	page,
}) => {
	await open(page, "files");
	await message(page).fill("Then draw it.");
	await page.keyboard.press("Enter");
	await expect(slot(page, "person-message").last()).toHaveAttribute(
		"data-state",
		"held",
	);
	await expect(card(page)).toHaveCount(1);
});

test("what was allowed says so in its record, and that it does not count any more", async ({
	page,
}) => {
	await open(page, "tool");
	await live(page);
	await answers(page).nth(1).click();
	const record = slot(page, "answer-record").first();
	await expect(record).not.toContainText("no longer in force");
	await record.getByRole("button").first().click();
	await expect(record).toContainText(
		"This tool, with any input, until you close the session or quit Studio.",
	);
	await record.getByRole("button", { name: /^Revoke/ }).click();
	await expect(record).toContainText("no longer in force");
	await expect(record).toContainText("It covered this tool, with any input.");
	await expect(record.getByRole("button", { name: /^Revoke/ })).toHaveCount(0);
});

for (const [kind, line] of [
	[
		"input",
		"You let it type into a running command. Studio cannot tell what that did.",
	],
	[
		"other",
		"You allowed 1 request that Studio does not know. It cannot tell what that did.",
	],
] as const)
	test(`${kind}: the summary says that it was allowed, and not that nothing changed`, async ({
		page,
	}) => {
		await open(page, kind);
		await live(page);
		await answers(page).first().click();
		const summary = slot(page, "turn-summary").last();
		await expect(summary).toContainText(line, { timeout: 15_000 });
		await expect(summary).not.toContainText("changed nothing");
	});

test("whoever denies and stops goes on in the message box, with the reason that they wrote", async ({
	page,
}) => {
	await open(page, "files");
	await live(page);
	await page.getByRole("button", { name: "Deny…" }).click();
	await page.keyboard.type("Keep them in the project");
	await page.getByRole("button", { name: "Back" }).click();
	await page.waitForTimeout(1100);
	await page.getByRole("button", { name: "Deny and stop" }).click();
	await expect(message(page)).toBeFocused();
	await expect(message(page)).toHaveValue("Keep them in the project");
});

test("where one of the four is not offered its place stays empty, and the others are where they always are", async ({
	page,
}) => {
	const places = async (kind: Kind) => {
		await open(page, kind, WIDE);
		return Object.fromEntries(
			await answers(page).evaluateAll((all) =>
				all.map((one) => {
					const { left, width } = one.getBoundingClientRect();
					return [one.dataset.answer, [left, width].map(Math.round)];
				}),
			),
		);
	};
	const { session, ...others } = await places("tool");
	expect(session).toBeDefined();
	expect(await places("input")).toEqual(others);
	// Nor does anything there say what the answers show.
	await expect(card(page)).not.toContainText("only be allowed");
});

test("the way to the permissions is in sight in a low window, with how many exceptions there are", async ({
	page,
}) => {
	await open(page, "tool", { width: 640, height: 480 });
	await page.getByRole("button", { name: "Show", exact: true }).click();
	await live(page);
	await answers(page).nth(1).click();
	await page.locator("[data-slot=preset]").click();
	const way = page.getByRole("menuitem", { name: /^Permissions…/ });
	await expect(way).toHaveAccessibleName("Permissions…, 1 exception");
	await expect(way).toBeInViewport({ ratio: 1 });
});

test("the session in the sidebar leads to the request that waits in it", async ({
	page,
}) => {
	await open(page, "files");
	await region(page, "sidebar")
		.getByRole("button", { name: /Stand-in session/ })
		.first()
		.click();
	await expect(card(page).getByRole("heading")).toBeFocused();
});

test("question: it takes no yes, and stopping the turn for it is no denial", async ({
	page,
}) => {
	await open(page, "question");
	const asked =
		"RNA-118 and RNA-240 have the same name and different sequences: 104 nt and 97 nt. Which one should I keep?";
	// Words to be read, and no code.
	const font = (name: string) =>
		slot(page, name)
			.getByText(asked)
			.first()
			.evaluate((el) => getComputedStyle(el).fontFamily);
	expect(await font("request-card")).not.toMatch(/mono/i);
	await live(page);
	// Neither is there an answer that has been left out without a word, nor a hint that has nothing to say.
	await expect(card(page).locator("[id$='-no-session']")).toHaveCount(0);
	await answers(page).last().click();
	const record = slot(page, "answer-record");
	await expect(record).toContainText("You ended the turn at this question");
	await expect(slot(page, "turn-summary").last()).toContainText(
		"1 question not answered in this turn",
	);
	await expect(slot(page, "turn-summary").last()).not.toContainText("denied");
	await record.getByRole("button").click();
	await expect(record.getByText(asked)).toHaveCount(2);
	expect(await font("answer-record")).not.toMatch(/mono/i);
});
