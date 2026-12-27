// The card of each kind of request that is no command to start, at /?shell (docs/design/workspace-interaction.md, section 4,
// "Other kinds of request"). What a card says of each kind is held by agent-card.spec.ts; here is what a person sees of it.
import { expect, type Page, test } from "@playwright/test";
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
const named = (at: number, name: string) =>
	FOUR.map((one, i) => (i === at ? name : one));
const TAKES: Record<Kind, readonly string[]> = {
	files: named(1, "Allow these files for the session"),
	rerun: FOUR,
	part: FOUR,
	input: FOUR.filter((_, i) => i !== 1),
	address: named(1, "Allow this address for the session"),
	permissions: named(0, "Allow for this turn").filter((_, i) => i !== 1),
	tool: named(1, "Allow this tool for the session"),
	question: ["Stop the turn"],
	other: FOUR.filter((_, i) => i !== 1),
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
			await live(page);
			await expect(answers(page)).toHaveText(TAKES[kind]);
			for (const button of await answers(page).all())
				await expect(button).toBeInViewport({ ratio: 1 });
			// No word on a button or under the answers is cut.
			const cut = await card(page).evaluate((el) =>
				[
					...el.querySelectorAll<HTMLElement>(
						"[data-answer], [data-slot=under-the-answers]",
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
			// What stands for the session says so in the words of its button.
			const session = TAKES[kind].find((name) => /session/.test(name));
			if (session)
				await expect(slot(page, "under-the-answers")).toContainText(
					/for the session/.test(session)
						? "“For the session”:"
						: "“For this session”:",
				);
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
		expect(at.text).toBe("@@ -1,4 +1,4 @@");
		// The sign stands there too: the ground is never all there is.
		expect(goes.text).toBe("-purine,48");
		expect(comes.text).toBe("+purine,47");
		expect(new Set([at.ground, goes.ground, comes.ground]).size).toBe(3);
		for (const { text, ground, whole } of lines) {
			expect(whole, `${text} goes from edge to edge`).toBe(true);
			if (text?.startsWith("+")) expect(ground).toBe(comes.ground);
		}
	});

test("files: how many lines come and go is told by sight and by ear, and what to do is said of these files", async ({
	page,
}) => {
	await open(page, "files");
	const change = card(page).getByRole("group", { name: "Change" });
	await expect(change).toContainText("families.csv · +2 −1");
	await expect(change).toContainText("README.md · new file · +3");
	await expect(change.getByText("2 added, 1 removed")).toHaveCount(1);
	await expect(change.getByText("3 added, 0 removed")).toHaveCount(1);
	await live(page);
	await answers(page).first().click();
	// The row of the turn names the change and does not call it a command.
	await expect(slot(page, "live-line")).toContainText(
		"Changing /data/shared/families.csv",
	);
	const record = slot(page, "answer-record");
	await record.getByRole("button").click();
	await expect(record.locator("[data-sign]")).toHaveCount(7);
});

test("a tool that is used is not said to run", async ({ page }) => {
	await open(page, "tool");
	await live(page);
	await answers(page).first().click();
	await expect(slot(page, "live-line")).toContainText(
		"Using zotero: add_items",
	);
});

test("question: it takes no yes, and stopping the turn for it is no denial", async ({
	page,
}) => {
	await open(page, "question");
	const asked =
		"Two records have the same name and different sequences. Which one should I keep?";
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
	await answers(page).click();
	const record = slot(page, "answer-record");
	await expect(record).toContainText(
		"You stopped the turn instead of answering",
	);
	await expect(slot(page, "turn-summary").last()).toContainText(
		"1 question not answered",
	);
	await expect(slot(page, "turn-summary").last()).not.toContainText("denied");
	await record.getByRole("button").click();
	await expect(record.getByText(asked)).toHaveCount(2);
	expect(await font("answer-record")).not.toMatch(/mono/i);
});
