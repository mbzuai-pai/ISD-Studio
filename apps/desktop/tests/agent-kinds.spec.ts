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
const open = (
	page: Page,
	requests: Kind | "four-choices",
	more: Partial<OpenOptions> = {},
) => openShell(page, { ...WIDE, requests, ...more });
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
	// The message box answers them, with the Stop of the turn beside it.
	question: [],
	several: [],
	secret: [],
	choice: ["RNA-118 the longer one", "RNA-240 the one in Rfam"],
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
	several: [],
	secret: [],
	choice: [],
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
			if (
				size.height > 600 ||
				["permissions", "question", "several", "secret", "choice"].includes(
					kind,
				)
			)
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
			expect(new Set(heights).size).toBe(Math.min(1, TAKES[kind].length));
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
		.getByText(/^Commands (can|reach)/)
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
		"Commands reach the network only where you allowed it",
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
		"Commands reach the network only where you allowed it",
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

test("question: whoever stops the turn has not answered it, and the message box asks for no answer any more", async ({
	page,
}) => {
	await open(page, "question");
	await region(page, "agent")
		.getByRole("button", { name: "Stop", exact: true })
		.click();
	await expect(card(page)).toHaveCount(0);
	const field = message(page);
	await expect(field).not.toHaveAttribute("placeholder", /your answer/);
	// It begins another turn: this one is over.
	await field.fill("The longer one.");
	await page.keyboard.press("Enter");
	await expect(slot(page, "person-message").last()).toContainText(
		"The longer one.",
	);
});

for (const [how, again] of [
	[
		"pressed twice",
		async (page: Page) => {
			for (let n = 0; n < 3; n++) {
				await page.keyboard.press("Enter");
				await page.waitForTimeout(120);
			}
		},
	],
	[
		"held",
		async (page: Page) => {
			// The first is the press itself, and the others come while it is held.
			await page.keyboard.down("Enter");
			for (let n = 0; n < 12; n++) {
				await page.waitForTimeout(80);
				await page.keyboard.down("Enter");
			}
			await page.keyboard.up("Enter");
		},
	],
] as const)
	test(`an Enter on the button that leads to the message box does not send what stands there, ${how}`, async ({
		page,
	}) => {
		await open(page, "files");
		await live(page);
		const draft = "half a thought that is not";
		await message(page).fill(draft);
		const before = await slot(page, "person-message").count();
		await answers(page).last().focus();
		await page.keyboard.press("Enter");
		await expect(message(page)).toBeFocused();
		await again(page);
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
		"Not sent: the agent asks a question. Send again to answer it with this.",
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
	await expect(
		slot(page, "answer-record").filter({ hasText: "You answered “RNA-118.”" }),
	).toHaveCount(1);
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
	// Longer than any question needs to be seen.
	await page.waitForTimeout(1100);
	await message(page).press("Enter");
	await expect(slot(page, "composer-lines")).toContainText("Not sent:");
	await expect(message(page)).toHaveValue(draft);
	await expect(card(page)).toHaveCount(1);
	// It is said in no more than one place, and heard by who does not look.
	await expect(page.getByRole("status")).toContainText(["Not sent:"]);
	await page.waitForTimeout(1100);
	await message(page).press("Enter");
	await expect(slot(page, "answer-record").last()).toContainText(
		`You answered “${draft}”`,
	);
});

test("question: + leads nowhere for the time being, and keeps the focus that it has", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, requests: "then-question" });
	await live(page);
	const attach = region(page, "agent").getByRole("button", { name: /^Attach/ });
	const menu = page.getByRole("menu");
	await attach.focus();
	// Another window answers, or the request goes by itself: nobody has pressed anything here.
	await answers(page)
		.first()
		.evaluate((el: HTMLElement) => el.click());
	await expect(card(page)).toContainText("asks a question");
	await expect(attach).toBeFocused();
	await expect(attach).toBeDisabled();
	for (const key of ["Enter", "Space", "ArrowDown"]) await attach.press(key);
	await attach.click({ force: true });
	await page.waitForTimeout(200);
	await expect(menu).toHaveCount(0);
	// In a low window it holds more than what can be attached, and leads there. Made high again it has lost no focus.
	await page.setViewportSize({ width: 1360, height: 330 });
	const all = region(page, "agent").locator("[data-slot=attach]");
	await expect(all).toBeEnabled();
	await all.focus();
	await page.setViewportSize({ width: 1360, height: 860 });
	await expect(all).toBeDisabled();
	await expect(all).toBeFocused();
	// With the question gone it leads where it led, and no menu opens for what was pressed before.
	await expect(menu).toHaveCount(0);
	await read(page);
	await message(page).fill("RNA-118");
	await message(page).press("Enter");
	await expect(card(page)).toHaveCount(0);
	await expect(attach).toBeEnabled();
	await expect(menu).toHaveCount(0);
	await attach.press("Enter");
	await expect(menu).toHaveCount(1);
});

test("a menu that stands open keeps what it holds when the message box changes its form", async ({
	page,
}) => {
	await openShell(page, {
		width: 1360,
		height: 420,
		requests: "then-question",
	});
	await live(page);
	const menu = page.getByRole("menu");
	await region(page, "agent").locator("[data-slot=attach]").click();
	const items = () => menu.getByRole("menuitem").allInnerTexts();
	const had = await items();
	expect(had.join()).toContain("Permissions…");
	await page.setViewportSize({ width: 1360, height: 860 });
	await expect(slot(page, "preset")).toBeVisible();
	await page.waitForTimeout(200);
	expect(await items()).toEqual(had);
	// The next time it holds what belongs to the form.
	await page.keyboard.press("Escape");
	await expect(menu).toHaveCount(0);
	await region(page, "agent").locator("[data-slot=attach]").click();
	await expect(menu).toHaveCount(1);
	expect((await items()).join()).not.toContain("Permissions…");
});

test("a menu that stands open keeps what it holds as a question goes", async ({
	page,
}) => {
	// So low that "+" holds all of it, with a question and without one.
	await openShell(page, { width: 1360, height: 330, requests: "question" });
	await expect(card(page)).toContainText("asks a question");
	// Under an open menu nothing else has a role: these are found past it.
	const attach = page.locator("[data-slot=attach]");
	const menu = page.getByRole("menu");
	const items = () => menu.getByRole("menuitem").allInnerTexts();
	await attach.click();
	const had = await items();
	expect(had.join()).toContain("Permissions…");
	expect(had.join()).not.toContain("From the project…");
	// The turn is stopped by its key, which needs no press under the menu.
	await page
		.locator("[data-slot=composer] [aria-label=Stop]")
		.evaluate((el: HTMLElement) => el.click());
	await expect(page.locator("[data-slot=request-card]")).toHaveCount(0);
	await page.waitForTimeout(200);
	expect(await items()).toEqual(had);
	// The next time it holds what can be attached as well.
	await page.keyboard.press("Escape");
	await attach.click();
	await expect(menu).toContainText("From the project…");
});

test("question: whoever presses again and again after they were told is heard half a second later", async ({
	page,
}) => {
	await justCome(page);
	await message(page).fill("RNA-118.");
	await page.clock.runFor(900);
	await page.keyboard.press("Enter");
	await expect(slot(page, "composer-lines")).toContainText("Not sent:");
	await page.clock.runFor(300);
	await page.keyboard.press("Enter");
	await expect(card(page)).toHaveCount(1);
	await page.clock.runFor(300);
	await page.keyboard.press("Enter");
	await page.clock.resume();
	await expect(
		slot(page, "answer-record").filter({ hasText: "You answered “RNA-118.”" }),
	).toHaveCount(1);
});

test("choice: in the lowest window of all the line that says who asks is only heard", async ({
	page,
}) => {
	await openIn(page, "four-choices", { width: 320, height: 256 });
	const heading = card(page).getByRole("heading");
	await expect(heading).toHaveText("Codex asks a question");
	expect((await heading.boundingBox())?.height).toBeLessThan(3);
	await openIn(page, "four-choices", { width: 640, height: 512 });
	expect((await heading.boundingBox())?.height).toBeGreaterThan(12);
});

test("question: whoever writes something else in place of what they had begun answers at once", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, requests: "then-question" });
	await live(page);
	await message(page).fill("also make the labels larger");
	await answers(page).first().click();
	await expect(card(page)).toContainText("asks a question");
	// That it is another request one sees: it looks like no other.
	await expect(card(page)).not.toContainText("Next request");
	await page.waitForTimeout(1100);
	await message(page).selectText();
	await page.keyboard.type("RNA-118.");
	await page.keyboard.press("Enter");
	await expect(slot(page, "answer-record").last()).toContainText(
		"You answered “RNA-118.”",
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
	await expect(
		slot(page, "answer-record").filter({ hasText: "You answered “RNA-118.”" }),
	).toHaveCount(1);
	await expect(slot(page, "composer-lines")).toHaveCount(0);
});

test("an Enter right after something was written in the message box sends it, however it was written", async ({
	page,
}) => {
	await open(page, "files");
	await live(page);
	await answers(page).last().click();
	await expect(message(page)).toBeFocused();
	// No key is pressed for this.
	await page.keyboard.insertText("Keep them.");
	await page.keyboard.press("Enter");
	await expect(slot(page, "person-message").last()).toContainText("Keep them.");
});

/** What stands on the canvas of a small window comes with a press. */
const openIn = async (
	page: Page,
	requests: Kind | "four-choices",
	size: { width: number; height: number },
) => {
	await open(page, requests, size);
	// The window knows it from the last time.
	const isAway = size.width < 868 && !(await card(page).isVisible());
	const show = page.getByRole("button", { name: "Show", exact: true });
	if (isAway) await show.click();
};
const WITHOUT = "Go on without an answer";
const LABELS = [
	"Remove the duplicates by name (Recommended)",
	"Remove the duplicates by sequence",
	"Keep all of them",
	"Stop here",
];

test("choice: the answers stand right under what is asked, each with its words whole", async ({
	page,
}) => {
	await open(page, "four-choices");
	await expect(answers(page)).toHaveCount(4);
	const at = await card(page).evaluate((el) => {
		const box = (one: Element | null) => {
			const { top, bottom } = one?.getBoundingClientRect() ?? new DOMRect();
			return { top, bottom };
		};
		return {
			asked: box(el.querySelector("[data-slot=request-command]")),
			all: [...el.querySelectorAll("[data-answer=choice]")].map(box),
			cut: [...el.querySelectorAll("[data-answer=choice] *")].filter(
				(one) => one.scrollWidth > one.clientWidth && one.clientWidth > 0,
			).length,
		};
	});
	expect(at.all[0].top - at.asked.bottom).toBeLessThan(16);
	for (const [i, { top }] of at.all.slice(1).entries())
		expect(top - at.all[i].bottom).toBeLessThan(10);
	expect(at.cut).toBe(0);
	// One line has its place under them for a press that did not count, and no more stands empty.
	await open(page, "choice");
	const empty = await card(page).evaluate((el) => {
		const last = [...el.querySelectorAll("[data-answer=choice]")].at(-1);
		return (
			el.getBoundingClientRect().bottom -
			(last?.getBoundingClientRect().bottom ?? 0)
		);
	});
	expect(empty).toBeGreaterThan(20);
	expect(empty).toBeLessThan(34);
});

for (const size of [
	{ width: 640, height: 440 },
	{ width: 320, height: 256 },
])
	test(`choice: with no room for all of them the last can be reached and pressed, at ${size.width} × ${size.height}`, async ({
		page,
	}) => {
		await openIn(page, "four-choices", size);
		// What is asked comes first, and what is further down is told by its name.
		const further = card(page).getByRole("button", { name: /^Further down/ });
		// By their number, and not by a name that would read as the answer itself.
		await expect(further).toHaveAccessibleName(
			size.height > 300 ? /: \d more answers?$/ : /Answers$/,
		);
		if (size.height > 300) {
			// The button brings one of them under the pointer: a second click is no answer.
			const at = await further.boundingBox();
			if (!at) throw new Error("it is not drawn");
			await live(page);
			await page.mouse.click(at.x + 9, at.y + 9, { clickCount: 1 });
			for (const pause of [120, 200, 300]) {
				await page.waitForTimeout(pause);
				await page.mouse.click(at.x + 9, at.y + 9);
			}
			await page.waitForTimeout(150);
			await expect(answers(page)).toHaveCount(4);
			await card(page)
				.locator("[data-card-body]")
				.evaluate((el) => el.scrollTo({ top: 0 }));
			await page.mouse.move(9, 300);
		}
		// The wheel moves the list from every place on it.
		const pill = await further.boundingBox();
		if (!pill) throw new Error("it is not drawn");
		const scrolled = () =>
			card(page)
				.locator("[data-card-body]")
				.evaluate((el) => el.scrollTop);
		await page.mouse.move(pill.x + 9, pill.y + 9);
		await page.mouse.wheel(0, 30);
		await expect.poll(scrolled).toBeGreaterThan(20);
		// Whoever scrolls moves them, and need not wait for that. Where none was in view they come into it with that.
		const isThere = size.height > 300;
		const inView = () =>
			card(page).evaluate((el) => {
				const body = el.querySelector("[data-card-body]");
				const { top = 0, bottom = 0 } = body?.getBoundingClientRect() ?? {};
				const asked = el.querySelector("[data-slot=request-command]");
				return {
					// The row over the foot names what is further down.
					choices: [...el.querySelectorAll("[data-answer=choice]")].filter(
						(one) => one.getBoundingClientRect().bottom <= bottom - 24,
					).length,
					asked: asked?.hasAttribute("data-cut") ? "cut" : "whole",
					room: bottom - top,
				};
			});
		const { choices, asked, room } = await inView();
		if (isThere) {
			expect(asked).toBe("whole");
			expect(choices).toBeGreaterThanOrEqual(2);
		} else expect(room).toBeGreaterThan(90);
		if (isThere) await live(page);
		const last = answers(page).last();
		await last.evaluate((el) =>
			el.closest("[data-card-body]")?.scrollBy({ top: 9999 }),
		);
		await expect(further).toHaveCount(0);
		if (!isThere) await live(page);
		else await page.waitForTimeout(250);
		await expect(card(page)).not.toHaveAttribute("data-settling", {
			timeout: 1,
		});
		await last.click();
		await expect(slot(page, "answer-record").last()).toContainText(
			"You answered “Stop here”",
		);
	});

test("choice: no press counts that began before the answers were there", async ({
	page,
}) => {
	await open(page, "four-choices");
	const at = await answers(page).first().boundingBox();
	if (!at) throw new Error("it is not drawn");
	await page.mouse.click(at.x + 20, at.y + 10);
	await expect(slot(page, "answers-say")).toContainText("Too early");
	await expect(answers(page)).toHaveCount(4);
	// Nor on what stands under them, also when it is let go after that.
	const skip = await card(page)
		.getByRole("button", { name: WITHOUT })
		.boundingBox();
	if (!skip) throw new Error("it is not drawn");
	await page.mouse.move(skip.x + 9, skip.y + 9);
	await page.mouse.down();
	await live(page);
	await page.mouse.up();
	await page.waitForTimeout(150);
	await expect(answers(page)).toHaveCount(4);
});

test("choice: a press that puts something away that lay over the answers is none of them", async ({
	page,
}) => {
	await open(page, "four-choices");
	await live(page);
	await region(page, "agent")
		.getByRole("button", { name: /^Limits: / })
		.click();
	await page.getByRole("menuitem", { name: /^Permissions/ }).click();
	const popover = page.locator("[data-slot=permission-popover]");
	await expect(popover).toBeVisible();
	await page.waitForTimeout(1300);
	// It lies over the others, and the first of them looks as if one could press it.
	const first = await answers(page).first().boundingBox();
	if (!first) throw new Error("it is not drawn");
	await page.mouse.click(first.x + 9, first.y + 9);
	await expect(popover).toHaveCount(0);
	await page.waitForTimeout(200);
	await expect(answers(page)).toHaveCount(4);
});

test("choice: the way on without an answer can be pressed where none of the answers is in view", async ({
	page,
}) => {
	await openIn(page, "four-choices", { width: 320, height: 256 });
	await live(page);
	await card(page).getByRole("button", { name: WITHOUT }).click();
	await expect(slot(page, "answer-record").last()).toContainText(
		"You gave no answer",
	);
});

test("choice: a press while the list still moves gives no answer, and one after that does", async ({
	page,
}) => {
	await openIn(page, "four-choices", { width: 640, height: 440 });
	await live(page);
	const one = await answers(page).nth(1).boundingBox();
	if (!one) throw new Error("it is not drawn");
	await page.mouse.move(one.x + 40, one.y + 12);
	await page.mouse.wheel(0, 40);
	const body = card(page).locator("[data-card-body]");
	await expect
		.poll(() => body.evaluate((el) => el.scrollTop))
		.toBeGreaterThan(9);
	// As close to the wheel as a press can be: on a slow machine the moment would be over before one from here came.
	await body.evaluate((el) => {
		el.scrollBy({ top: 1 });
		el.addEventListener(
			"scroll",
			() => {
				const button = el.querySelector<HTMLElement>("[data-answer=choice]");
				const of = { bubbles: true, pointerType: "mouse" };
				button?.dispatchEvent(new PointerEvent("pointerdown", of));
				button?.dispatchEvent(new PointerEvent("pointerup", of));
				button?.click();
			},
			{ once: true },
		);
		el.scrollBy({ top: 1 });
	});
	await expect(slot(page, "answers-say")).toContainText("Too early");
	await expect(answers(page)).toHaveCount(4);
	// To press the third one it is brought into view, which moves the list once more: who was too early presses again.
	await expect(async () => {
		await live(page);
		const third = answers(page).nth(2);
		if (await third.count()) await third.click({ timeout: 1000 });
		await expect(slot(page, "answer-record").last()).toContainText(
			"You answered “Keep all of them”",
			{ timeout: 1000 },
		);
	}).toPass();
});

test("choice: another size of the window leaves the list where the person had scrolled it", async ({
	page,
}) => {
	await openIn(page, "four-choices", { width: 640, height: 440 });
	const body = card(page).locator("[data-card-body]");
	const at = () => body.evaluate((el) => el.scrollTop);
	await body.evaluate((el) => el.scrollTo({ top: 60 }));
	await expect.poll(at).toBe(60);
	await page.setViewportSize({ width: 640, height: 430 });
	await page.waitForTimeout(400);
	expect(await at()).toBe(60);
});

test("choice: a question that need not be answered is left without one with one press, and nobody is asked why", async ({
	page,
}) => {
	await open(page, "four-choices");
	await live(page);
	await page.waitForTimeout(1100);
	const skip = card(page).getByRole("button", { name: WITHOUT });
	// It is none of the answers, and does not look like one.
	const NOTHING = /^(rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(, )?)+$/;
	await expect(skip).toHaveCSS("box-shadow", NOTHING);
	await expect(answers(page).first()).not.toHaveCSS("box-shadow", NOTHING);
	// Its name says what it does, and nothing says it again.
	const say = slot(page, "answers-say");
	await expect(say).toHaveText("", { useInnerText: true });
	await skip.hover();
	await page.waitForTimeout(150);
	await expect(say).toHaveText("", { useInnerText: true });
	await skip.click();
	await expect(card(page)).toHaveCount(0);
	await expect(slot(page, "answer-record").last()).toContainText(
		"You gave no answer",
	);
	// The record keeps what there was to choose from, and what the agent said of it.
	const record = slot(page, "answer-record").last();
	await expect(record).not.toContainText("12 of 412 records go");
	await record.getByRole("button").first().click();
	await expect(record).toContainText("12 of 412 records go");
	// One that has to be answered has no such button.
	await open(page, "choice");
	await expect(card(page).getByRole("button")).toHaveCount(2);
});

test("a card has the same form with reduced motion, and nothing of it is cut that has room", async ({
	browser,
}) => {
	for (const kind of ["question", "rerun", "tool", "address"] as const) {
		const forms = [];
		for (const reducedMotion of ["no-preference", "reduce"] as const) {
			// A window of its own, in which the card comes with the press on Show.
			const page = await browser.newPage({ baseURL: DEV, reducedMotion });
			await openIn(page, kind, { width: 640, height: 512 });
			await live(page);
			forms.push(
				await card(page).evaluate((el) => ({
					card: el.clientHeight,
					cut: el.querySelectorAll("[data-cut]").length,
					isLow: el.closest("[data-low]") !== null,
				})),
			);
			await page.close();
		}
		expect(forms[1], kind).toEqual(forms[0]);
		expect(forms[0].cut, kind).toBe(0);
	}
});

test("choice: the keyboard goes from what is asked to each of them in turn", async ({
	page,
}) => {
	await openIn(page, "four-choices", { width: 640, height: 512 });
	await live(page);
	await card(page).getByRole("heading").focus();
	const seen: string[] = [];
	for (let n = 0; n < 8 && seen.length < 5; n++) {
		await page.keyboard.press("Tab");
		const on = page.locator("[data-answer]:focus");
		if (await on.count()) {
			seen.push((await on.evaluate((el) => el.firstChild?.textContent)) ?? "");
			await expect(on).toBeInViewport({ ratio: 1 });
		}
	}
	expect(seen).toEqual([...LABELS, WITHOUT]);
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

const send = (page: Page) =>
	region(page, "agent").getByRole("button", { name: "Send" });
/** What is sent counts as an answer from a second after the question came into view, and nothing on the card tells when that is. */
const read = async (page: Page) => {
	await expect(card(page)).toBeVisible();
	await page.waitForTimeout(1100);
};

test("question: what is written answers it, and the turn goes on", async ({
	page,
}) => {
	await open(page, "question");
	await read(page);
	const before = await slot(page, "person-message").count();
	// Nothing on it leads to the box right under it, and nothing stops the turn a second time.
	await expect(card(page).getByRole("button")).toHaveCount(0);
	const field = message(page);
	await expect(field).toHaveAttribute("placeholder", /^Write your answer/);
	await field.fill("RNA-118, the longer one.");
	await expect(send(page)).toHaveAccessibleDescription("Send your answer");
	await page.keyboard.press("Enter");
	await expect(card(page)).toHaveCount(0);
	await expect(slot(page, "answer-record")).toContainText(
		"You answered “RNA-118, the longer one.”",
	);
	// It is no message, and ended nothing.
	await expect(slot(page, "person-message")).toHaveCount(before);
	await expect(slot(page, "live-line")).toContainText("Running");
	await expect(region(page, "agent")).not.toContainText(
		"Ended with your answer",
	);
	await expect(field).toHaveValue("");
	await expect(field).toBeFocused();
	await expect(field).not.toHaveAttribute("placeholder", /your answer/);
});

test("question: an answer of more than a few words has its first line under the record, and all of it inside", async ({
	page,
}) => {
	await open(page, "question");
	await read(page);
	const lines = [
		"Keep RNA-118, because the shorter one lacks the closing stem.",
		"Name the other one RNA-118b, so that nobody looks for it in vain.",
	];
	await message(page).fill(lines.join("\n"));
	await page.keyboard.press("Enter");
	const record = slot(page, "answer-record");
	await expect(record).toContainText("You answered this");
	// With the sign that there is more of it.
	await expect(slot(page, "answer-why")).toHaveText(`“${lines[0]} …”`);
	await record.getByRole("button").first().click();
	await expect(slot(page, "answer-why")).toBeHidden();
	const own = record.getByRole("definition").filter({ hasText: lines[0] });
	await expect(own).toContainText(lines[1]);
});

test("question: what is attached is out of sight while words are all that an answer takes, and there again after it", async ({
	page,
}) => {
	const chip = region(page, "agent").getByText("RNA-001 Stem 3").last();
	const attached = slot(page, "view-chip");
	await open(page, "files");
	await expect(attached).toHaveCount(1);
	await expect(chip).toBeVisible();
	await open(page, "question");
	await expect(attached).toHaveCount(0);
	// Nor can more be attached that nobody would see. "+" keeps its place: what stood beside it would come under the pointer.
	const attach = region(page, "agent").getByRole("button", { name: /^Attach/ });
	await expect(attach).toBeDisabled();
	await read(page);
	await message(page).fill("RNA-118");
	await page.keyboard.press("Enter");
	await expect(card(page)).toHaveCount(0);
	await expect(attached).toHaveCount(1);
	await expect(attach).toBeEnabled();
	// A message after the turn takes it along.
	await open(page, "secret");
	await expect(attached).toHaveCount(1);
	// Neither is it counted where the message box is one row.
	const count = slot(page, "attached-count");
	await openIn(page, "secret", { width: 640, height: 400 });
	await expect(count).toHaveCount(1);
	await openIn(page, "question", { width: 640, height: 400 });
	await expect(message(page)).toBeVisible();
	await expect(count).toHaveCount(0);
});

test("question: a second press on the last answer is none on what comes under the pointer after it", async ({
	page,
}) => {
	await open(page, "four-choices");
	await live(page);
	const sees = region(page, "agent").getByRole("switch");
	const out = await card(page)
		.getByRole("button", { name: WITHOUT })
		.boundingBox();
	if (!out) throw new Error("it is not drawn");
	await page.mouse.click(out.x + 20, out.y + out.height - 4);
	await expect(card(page)).toHaveCount(0);
	await expect(sees).toBeVisible();
	const at = await sees.boundingBox();
	if (!at) throw new Error("it is not drawn");
	const was = await sees.getAttribute("aria-checked");
	await page.mouse.click(at.x + 9, at.y + 9);
	await expect(sees).toHaveAttribute("aria-checked", was ?? "");
	// Half a second later a press is meant for it.
	await page.waitForTimeout(700);
	await page.mouse.click(at.x + 9, at.y + 9);
	await expect(sees).not.toHaveAttribute("aria-checked", was ?? "");
});

test("choice: a long answer can be read while it is written, also where the choices have all the room", async ({
	page,
}) => {
	await openIn(page, "four-choices", { width: 960, height: 640 });
	await live(page);
	const field = message(page);
	const lines = () =>
		field.evaluate((el) => Math.floor((el.clientHeight - 12) / 21));
	expect(await lines()).toBe(1);
	await field.fill(
		"Remove those by sequence, but keep both of a pair where one of them has a structure. ".repeat(
			4,
		),
	);
	await expect.poll(lines).toBe(3);
	// The question stays, and what it takes is above the box.
	const [asked, box] = await Promise.all([
		slot(page, "request-command").boundingBox(),
		region(page, "agent").locator("[data-slot=composer]").boundingBox(),
	]);
	expect(asked?.height ?? 0).toBeGreaterThan(50);
	expect((asked?.y ?? 0) + (asked?.height ?? 0)).toBeLessThan(box?.y ?? 0);
	await field.fill("");
	await expect.poll(lines).toBe(1);
});

test("several: what is written answers all of them, and the turn goes on", async ({
	page,
}) => {
	await open(page, "several");
	await read(page);
	const field = message(page);
	await expect(field).toHaveAttribute("placeholder", /^Write your answers/);
	await field.fill("RNA-118. Call the other one RNA-118b.");
	await expect(send(page)).toHaveAccessibleDescription("Send your answer");
	await page.keyboard.press("Enter");
	await expect(card(page)).toHaveCount(0);
	const record = slot(page, "answer-record");
	await expect(record).toContainText(
		"You answered “RNA-118. Call the other one RNA-118b.”",
	);
	await expect(slot(page, "live-line")).toContainText("Running");
	await record.getByRole("button").first().click();
	await expect(record).toContainText("What should the other one be called?");
});

for (const requests of ["question", "choice", "several"] as const)
	test(`${requests}: while the canvas is shown the question itself stands over the message box`, async ({
		page,
	}) => {
		await open(page, requests, { width: 640, height: 512 });
		const strip = page.getByText(
			"Codex asks: “RNA-118 and RNA-240 have the same name",
		);
		await expect(strip).toBeVisible();
		await expect(
			page.getByText(/asks (a|\d) question/).filter({ visible: true }),
		).toHaveCount(0);
		// No choice is in sight to which there could be another one.
		await expect(
			page.getByRole("textbox", { name: /^Message to/ }),
		).toHaveAttribute("placeholder", /^Write your/);
	});

test("secret: the message box answers it at once, and the answer is not held back until the agent is done", async ({
	page,
}) => {
	await open(page, "secret");
	await read(page);
	const field = message(page);
	await expect(field).toHaveAttribute("placeholder", /^Write your answer/);
	await field.fill("RNA-118, the longer one.");
	await expect(send(page)).toHaveAccessibleDescription(
		"Send your answer. It ends this turn.",
	);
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

test("secret: while the agent takes its time to stop, the answer stands there on its way, and goes out once", async ({
	page,
}) => {
	await open(page, "secret", { stop: "slow" });
	await read(page);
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
	await region(page, "agent")
		.getByRole("button", { name: "Stop", exact: true })
		.click();
	const record = slot(page, "answer-record");
	await expect(record).toContainText("Not answered in this turn");
	await expect(slot(page, "turn-summary").last()).toContainText(
		"1 question not answered in this turn",
	);
	await expect(slot(page, "turn-summary").last()).not.toContainText("denied");
	await record.getByRole("button").click();
	await expect(record.getByText(asked)).toHaveCount(2);
	expect(await font("answer-record")).not.toMatch(/mono/i);
});
