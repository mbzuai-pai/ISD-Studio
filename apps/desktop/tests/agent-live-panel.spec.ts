// The agent panel as a service feeds it (`src/workspace/agent/useLiveSession.ts`): a person writes, answers and stops, and what
// they see is what the service told. The service is pretended (`src/workspace/dev/serviceStandIn.ts`); all that is drawn, and all
// that follows it, is what the window has.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";
import {
	answer,
	asked,
	card,
	composer,
	does,
	field,
	hears,
	held,
	limits,
	open,
	panel,
	say,
	turns,
} from "./live-panel";
import { openShell } from "./shell-page";

test.use({ baseURL: DEV });
const slot = (page: Page, name: string) => page.locator(`[data-slot=${name}]`);

test("a message is answered, and nothing is offered that the session cannot do", async ({
	page,
}) => {
	await open(page);
	await expect(panel(page).getByRole("button", { name: "Attach" })).toHaveCount(
		0,
	);
	await expect(
		panel(page).getByRole("button", { name: "Which records have no Stem 3?" }),
	).toHaveCount(0);
	await say(page, "Hello there");
	await expect(turns(page)).toHaveCount(1);
	await expect(turns(page)).toContainText("You wrote: Hello there");
	await expect(field(page)).toHaveText("");
	const [message] = await asked(page);
	expect(message.route).toBe("sendMessage");
	expect(message.rest[0]).toEqual({
		text: "Hello there",
		message_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
		// What the buttons said.
		runs_with: { preset: "ask", model: "small" },
	});
});

test("a job is shown with what it runs on, and its card says that it goes on without the agent", async ({
	page,
}) => {
	await open(page);
	await say(page, "Job many");
	await expect(card(page).getByRole("heading")).toHaveText(
		"Codex asks to run a job",
	);
	// The sentence is Studio's, and in the block stands only what the agent gives.
	const SENTENCE =
		"Predict 480 sequences with 10M-Alpha (revision 1f0c2d94), on this computer's GPU.";
	await expect(slot(page, "request-says")).toHaveText(SENTENCE);
	const job = card(page).getByRole("group", { name: "Job" });
	await expect(job).not.toContainText("Predict");
	const lines = job.locator("span.block");
	await expect(lines).toHaveCount(5);
	await expect(lines.last()).toHaveText("… 477 more, not shown here …");
	// Whoever comes to the heading hears the sentence too.
	await expect(card(page).getByRole("heading")).toHaveAccessibleDescription(
		SENTENCE,
	);
	// What outlasts the turn is said before anybody comes to an answer.
	await expect(card(page).locator("dl")).toHaveText(
		"Runsuntil it is done, even if you stop the agent",
	);
	await expect(
		card(page).getByRole("button", { name: "Allow for this session" }),
	).toHaveCount(0);
	const once = card(page).getByRole("button", { name: "Allow once" });
	await once.hover();
	await expect(card(page)).toContainText(
		"It starts once the jobs before it are done.",
	);
	await answer(page, "Allow once");
	await expect(card(page)).toHaveCount(0);
	const [, reply] = await asked(page);
	expect(reply.route).toBe("replyToRequest");
	expect(reply.rest[1]).toMatchObject({ option: "allow-once" });
	await expect(turns(page)).toContainText("You allowed this once");
	const record = slot(page, "answer-record");
	await expect(record).toContainText("Predict 480 sequences");
	// It opens to the same: the sentence, and apart from it what the job was given.
	await record.getByRole("button").first().click();
	await expect(record.locator("p").filter({ hasText: SENTENCE })).toBeVisible();
	await expect(record.getByRole("group", { name: "Job" })).toHaveText(
		/^workflow: rna_classification.*not shown here …$/s,
	);
});

test("a Stop takes the question about a job away, and nobody is left to answer it", async ({
	page,
}) => {
	await open(page);
	await say(page, "Job");
	await expect(card(page)).toBeVisible();
	await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
	await expect(card(page)).toHaveCount(0);
	await expect(turns(page)).toContainText("Stopped by you");
	// What its own tools do Studio knows.
	await expect(turns(page)).not.toContainText("cannot tell");
	// One that has come to its end leaves its question, and the next one's Stop is about that one.
	await say(page, "Job");
	await expect(card(page)).toBeVisible();
	await does(page, (service) => service.finish());
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(3);
	await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
	await expect(turns(page).last()).toContainText("Stopped by you");
	await expect(card(page)).toBeVisible();
});

test("to cancel another one's job is asked in one sentence", async ({
	page,
}) => {
	await open(page);
	await say(page, "Job cancel");
	await expect(card(page).getByRole("heading")).toHaveText(
		"Codex asks to cancel a job",
	);
	await expect(slot(page, "request-says")).toHaveText(
		"Cancel job 12, which another agent session submitted: train a probe on dataset 7 (120 records) with 10M-Alpha.",
	);
	await expect(card(page).getByRole("group", { name: "Job" })).toHaveCount(0);
	await expect(card(page).locator("dl")).toHaveText(
		/^Runningsince \d\d:\d\d(?: on .+)?\. What it has computed is lost\.$/,
	);
	// Whoever comes to the answer by its name hears what it costs: no words of its own say it.
	await expect(
		card(page).getByRole("button", { name: "Allow once" }),
	).toHaveAccessibleDescription(/What it has computed is lost\.$/);
	await expect(
		card(page).getByRole("button", { name: /^Deny and stop/ }),
	).not.toHaveAccessibleDescription(/computed/);
	await answer(page, /^Deny and stop agent/);
	await expect(turns(page)).toContainText("Stopped by you");
	const record = slot(page, "answer-record");
	await expect(record).toContainText("Cancel job 12");
	await record.getByRole("button").first().click();
	await expect(record).toContainText("train a probe on dataset 7");
	// How far it was by then is no longer so.
	await expect(record).not.toContainText("What it has computed");
	await expect(record.getByRole("group", { name: "Job" })).toHaveCount(0);
});

test("a job's sentence with a character that is not seen shows it, and says so", async ({
	page,
}) => {
	await open(page);
	await say(page, "Job odd");
	await expect(slot(page, "request-says")).toContainText("10MU+200B-Alpha");
	const warning = slot(page, "hidden-characters");
	await expect(warning).toHaveText(
		"Contains 1 hidden character, shown in a frame. It can make one name look like another.",
	);
	// Under the sentence, where nobody has to scroll to it, and what the sentence says the block does not say again.
	const job = card(page).getByRole("group", { name: "Job" });
	const bottom = async (of: Locator) => {
		const box = await of.boundingBox();
		return (box?.y ?? 0) + (box?.height ?? 0);
	};
	expect((await job.boundingBox())?.y).toBeGreaterThan(
		(await bottom(warning)) + 7,
	);
	expect((await warning.boundingBox())?.y).toBeGreaterThanOrEqual(
		await bottom(slot(page, "request-says")),
	);
	await expect(job).not.toContainText("10M");
	// The record of the answer shows it as well.
	await answer(page, "Allow once");
	const record = slot(page, "answer-record");
	await record.getByRole("button").first().click();
	await expect(record.locator("p").first()).toContainText("10MU+200B-Alpha");
});

test("what Studio hid in a job's sentence is said on the card and in the record", async ({
	page,
}) => {
	await open(page);
	await say(page, "Job secret");
	await expect(slot(page, "request-says")).toContainText("10M-<secret>-Alpha");
	await expect(slot(page, "hidden-parts")).toBeVisible();
	await answer(page, "Allow once");
	const record = slot(page, "answer-record");
	await record.getByRole("button").first().click();
	await expect(record.locator("[data-slot=hidden-parts]")).toBeVisible();
});

const opensLow = async (page: Page, words: string, height: number) => {
	await open(page);
	await say(page, words);
	await expect(card(page)).toBeVisible();
	await page.setViewportSize({ width: 640, height });
	// The panel takes the whole window then, and nothing in it is measured before it does.
	const shows = page.getByRole("button", { name: "Show", exact: true });
	await expect(async () => {
		if (await shows.isVisible()) await shows.click();
		const box = await card(page).boundingBox({ timeout: 500 });
		expect(box?.width).toBeGreaterThan(500);
	}).toPass();
};
for (const [words, height, lines] of [
	["Job many", 400, 5],
	["Job many", 342, 5],
	["Job", 342, 4],
] as const)
	test(`in a window ${height} px high "${words}" is allowed when each of its lines has been in sight, and not before`, async ({
		page,
	}) => {
		await opensLow(page, words, height);
		const once = card(page).getByRole("button", { name: "Allow once" });
		const says = slot(page, "request-says");
		const part = card(page).getByRole("group", { name: "Job" });
		const seen = new Set<string>();
		/** The lines whose middle nothing lies over. */
		const looks = async () => {
			for (const all of [says.locator("p"), part.locator("span.block")])
				for (const line of await all.all())
					if (
						await line.evaluate((el) => {
							const { left, top, height } = el.getBoundingClientRect();
							const on = document.elementFromPoint(left + 20, top + height / 2);
							return el.contains(on);
						})
					)
						seen.add((await line.textContent()) ?? "");
		};
		await page.waitForTimeout(1200);
		await looks();
		expect(seen.size).toBeLessThan(lines + 1);
		while (seen.size < lines + 1) {
			await once.click();
			await expect(card(page)).toContainText(
				/Not allowed yet: \d more lines? of the (request|job)\. (The next|It is|They are)/,
			);
			// What it says is there now is there.
			const before = seen.size;
			await looks();
			expect(seen.size).toBeGreaterThan(before);
			await page.waitForTimeout(1200);
		}
		await once.click();
		await expect(card(page)).toHaveCount(0);
		expect(await asked(page)).toHaveLength(2);
	});

test("a sentence that another text of its card lies over has not been in sight", async ({
	page,
}) => {
	await open(page);
	await page.addStyleTag({
		content:
			"[data-slot=request-command] { margin-top: -40px; position: relative }",
	});
	await say(page, "Job");
	await page.waitForTimeout(1200);
	const once = card(page).getByRole("button", { name: "Allow once" });
	await once.click();
	await expect(card(page)).toContainText(
		"Not allowed yet: 1 more line of the request.",
	);
	await expect(card(page)).not.toContainText("shown now");
	await page.addStyleTag({
		content: "[data-slot=request-command] { margin-top: 0 }",
	});
	await page.waitForTimeout(1200);
	await once.click();
	await expect(card(page)).toHaveCount(0);
});

test("a line that is in sight and covered is waited for where it stands", async ({
	page,
}) => {
	await opensLow(page, "Job many", 400);
	const box = await slot(page, "request-says").boundingBox();
	await page.evaluate((box) => {
		const over = document.createElement("div");
		over.id = "over";
		over.style.cssText = `position:fixed;z-index:99;left:${box?.x}px;top:${box?.y}px;width:${box?.width}px;height:${box?.height}px`;
		document.body.append(over);
	}, box);
	// It has been seen before: another width makes other lines of it.
	await page.setViewportSize({ width: 660, height: 400 });
	await page.waitForTimeout(1200);
	const body = card(page).locator("[data-card-body]");
	expect(await body.evaluate((at) => at.scrollTop)).toBe(0);
	await card(page).getByRole("button", { name: "Allow once" }).click();
	await expect(card(page)).toContainText(
		/Not allowed yet: \d more lines? of the request/,
	);
	await expect(card(page)).not.toContainText("shown now");
	expect(await body.evaluate((at) => at.scrollTop)).toBe(0);
});

test("in a window in which next to nothing has room the command has its line", async ({
	page,
}) => {
	await opensLow(page, "Run make all", 370);
	const once = card(page).getByRole("button", { name: "Allow once" });
	await page.waitForTimeout(1200);
	await once.click();
	await expect(card(page)).toContainText(
		"Not allowed yet: 1 more line of the command. It is shown now.",
	);
	await expect(slot(page, "request-command")).toContainText("make all");
	await page.waitForTimeout(1200);
	await once.click();
	await expect(card(page)).toHaveCount(0);
	expect(await asked(page)).toHaveLength(2);
});

test("a question about a job that outlasts its turn is not told of as something that Studio cannot tell", async ({
	page,
}) => {
	await open(page);
	await say(page, "Job");
	await expect(card(page)).toBeVisible();
	await does(page, (service) => service.finish());
	await expect(turns(page)).toContainText("Done");
	await expect(card(page)).toBeVisible();
	await expect(turns(page)).not.toContainText("cannot tell");
});

test("no job is cancelled before all of the sentence that names it has been in sight", async ({
	page,
}) => {
	const once = card(page).getByRole("button", { name: "Allow once" });
	const opensIn = (height: number) => opensLow(page, "Job cancel", height);
	/** It counts once the lines have stood there for a moment. */
	const presses = async (says: RegExp) => {
		await page.waitForTimeout(1200);
		await once.click();
		await expect(card(page)).toContainText(says);
	};
	await opensIn(256);
	await presses(
		/^.*Not allowed yet: there is no room to show the request here/s,
	);
	await presses(/Not allowed yet: there is no room/);
	// With room for one of its two lines at first a press shows the other.
	await page.setViewportSize({ width: 1360, height: 860 });
	await opensIn(370);
	await presses(
		/Not allowed yet: 1 more line of the request\. It is shown now\./,
	);
	expect(await asked(page)).toHaveLength(1);
	await page.waitForTimeout(1200);
	await once.click();
	await expect(card(page)).toHaveCount(0);
	expect(await asked(page)).toHaveLength(2);
	// Whoever makes the window larger has both in sight, and is not told any more that one is missing.
	await page.setViewportSize({ width: 1360, height: 860 });
	await opensIn(370);
	await page.setViewportSize({ width: 360, height: 380 });
	await presses(/Not allowed yet: \d more lines of the request\. The next/);
	await page.setViewportSize({ width: 360, height: 800 });
	await expect(card(page)).not.toContainText("Not allowed yet");
	await page.waitForTimeout(1200);
	await once.click();
	await expect(card(page)).toHaveCount(0);
});

/** Runs a command in each of so many turns: only the first one's end is a card. */
const runs = async (page: Page, n: number) => {
	await say(page, `Run make ${n}`);
	await expect(card(page)).toContainText(`make ${n}`);
	await page.evaluate(
		(id) =>
			window.shellDev?.service?.routes.replyToRequest("session-1", id, {
				option: "allow-once",
			}),
		`approval-${n}`,
	);
	await expect(turns(page).nth(n - 1)).toContainText("Done.");
};
const summary = (page: Page) =>
	panel(page).locator('[data-slot="turn-summary"]').last();
const says = (page: Page) => summary(page).locator("[data-said]:visible");

test("what changed in the folder comes to the summary once Studio has looked, and is told once", async ({
	page,
}) => {
	await open(page);
	for (const n of [1, 2, 3]) await runs(page, n);
	const heard = await hears(page);
	const row = summary(page).getByRole("button", { name: /^Done/ });
	await expect(row).toHaveText(/^Done · \d\d:\d\d · ran without limits/);
	const before = await row.boundingBox();
	await does(page, (service) =>
		service.found(["+figures/arc.svg", "folds.csv", "-old.csv"], {
			more_files: 7,
		}),
	);
	await expect(says(page)).toHaveText([
		"In the folder while this turn ran",
		"old.csv, deleted",
		"folds.csv, changed",
		"figures/arc.svg, new",
		"and 7 more files",
	]);
	// The row stays the row that it was, the files stand under it, and all of it is in sight.
	await expect(summary(page)).toHaveAttribute("data-line");
	await expect(row).toHaveText(/^Done · \d\d:\d\d · ran without limits$/);
	expect((await row.boundingBox())?.x).toBe(before?.x);
	await expect(says(page).last()).toBeInViewport();
	await expect(summary(page).getByRole("list").first()).toMatchAriaSnapshot(`
		- list:
		  - listitem:
		    - text: In the folder while this turn ran
		    - list:
		      - listitem: old.csv, deleted
		      - listitem: folds.csv, changed
		      - listitem: figures/arc.svg, new
		      - listitem: and 7 more files
	`);
	const told = "10 files changed in the folder while it ran, 1 deleted";
	await expect.poll(heard).toEqual([told]);
	// That there may be more makes no card of it.
	await runs(page, 4);
	await does(page, (service) => service.found(["a.csv"], { looked: "part" }));
	await expect(says(page).last()).toHaveText(
		"There may be more: Studio could not look everywhere",
	);
	await expect(summary(page)).toHaveAttribute("data-line");
	// Whoever heard that files may have changed hears as well that none has.
	await limits(page).click();
	await page
		.getByRole("menuitemradio", { name: /^Work in this project/ })
		.click();
	await say(page, "Work");
	await expect(
		panel(page).getByRole("button", { name: "Stop", exact: true }),
	).toBeVisible();
	await does(page, (service) => service.finish());
	await expect(summary(page)).toContainText("files may have changed");
	await does(page, (service) => service.found([]));
	await expect
		.poll(async () => (await heard()).at(-1))
		.toBe("No change seen in the project folder");
	await expect(says(page)).toHaveCount(0);
	await expect(summary(page)).not.toContainText("may have changed");
	// So it is with a tool that an earlier turn told of.
	for (const n of [6, 7]) {
		await say(page, "Use BLAST");
		await expect(turns(page).nth(n - 1)).toContainText(/Done[ .]/);
	}
	await expect(summary(page)).toContainText("files may have changed");
	const nones = async () =>
		(await heard()).filter((one) => one.startsWith("No change")).length;
	expect(await nones()).toBe(1);
	await does(page, (service) => service.found([]));
	await expect.poll(nones).toBe(2);
	// Whatever else comes, each is told once.
	await does(page, (service) => service.end());
	await page.waitForTimeout(400);
	expect(await nones()).toBe(2);
});

test("of many files the first are named, and all of them once somebody asks", async ({
	page,
}) => {
	await open(page);
	await runs(page, 1);
	await does(page, (service) =>
		service.found(["a", "b", "c", "d", "e", "f", "g", "-h"], { more_files: 9 }),
	);
	const more = summary(page).getByRole("button", { name: "and 12 more files" });
	const changed = (names: string) =>
		[...names].map((name) => `${name}, changed`);
	const first = ["h, deleted", ...changed("abcd")];
	await expect(says(page).filter({ hasText: /^(h|[a-g],|and)/ })).toHaveText(
		first,
	);
	await more.focus();
	await page.keyboard.press("Enter");
	const less = summary(page).getByRole("button", { name: "Fewer" });
	await expect(less).toBeFocused();
	await expect(less).toHaveAttribute("aria-expanded", "true");
	await expect(says(page).filter({ hasText: /^(h|[a-g],|and)/ })).toHaveText([
		...first,
		...changed("efg"),
		"and 9 more files",
	]);
	await page.keyboard.press("Enter");
	await expect(more).toBeFocused();
	// A copy has them all, whether they are shown or not.
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await summary(page).getByRole("button", { name: "Turn menu" }).click();
	await page.getByRole("menuitem", { name: "Copy the summary" }).click();
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toContain(
			[
				"\nIn the folder while this turn ran",
				...[...first, ...changed("efg"), "and 9 more files\n"],
			].join("\n  "),
		);
});

test("whoever opens the other files with the keyboard in a small window sees them, and is still on the button", async ({
	page,
}) => {
	await open(page);
	await runs(page, 1);
	await does(page, (service) =>
		service.found(Array.from({ length: 12 }, (_, n) => `+fold-${n + 1}.csv`)),
	);
	await runs(page, 2);
	await page.setViewportSize({ width: 640, height: 512 });
	await page
		.getByRole("group", { name: "Canvas or agent" })
		.getByRole("button", { name: /^Agent/ })
		.click();
	const ended = panel(page).locator('[data-slot="turn-summary"]').first();
	const more = ended.getByRole("button", { name: "and 7 more new files" });
	await more.focus();
	await more.evaluate((el) => el.scrollIntoView({ block: "end" }));
	await page.keyboard.press("Enter");
	const less = ended.getByRole("button", { name: "Fewer" });
	await expect(less).toBeFocused();
	await expect(less).toBeInViewport({ ratio: 1 });
	await expect(ended.getByText("fold-12.csv")).toBeInViewport();
	// It has the sign of all that opens, and that turns.
	const turned = (el: SVGElement) => getComputedStyle(el).rotate;
	await expect.poll(() => less.locator("svg").evaluate(turned)).toBe("-90deg");
	await page.keyboard.press("Enter");
	await expect.poll(() => more.locator("svg").evaluate(turned)).toBe("none");
});

test("of very many files the first are in sight once they are opened", async ({
	page,
}) => {
	await open(page);
	await runs(page, 1);
	await does(page, (service) =>
		service.found(Array.from({ length: 80 }, (_, n) => `+fold-${n + 1}.csv`)),
	);
	await summary(page)
		.getByRole("button", { name: /^and 75 more/ })
		.click();
	const first = says(page).filter({ hasText: "fold-6.csv" });
	await expect(first).toBeInViewport({ ratio: 1 });
	await page.waitForTimeout(300);
	await expect(first).toBeInViewport({ ratio: 1 });
});

test("a long name of a file stays in the panel to its end", async ({
	page,
}) => {
	await open(page);
	await runs(page, 1);
	await does(page, (service) =>
		service.found([
			"analysis/riboswitch_SHAPE_reactivities_normalised_by_the_2_to_8_percent_rule_replicate_3.csv",
		]),
	);
	await expect(says(page).nth(1)).toContainText("replicate_3.csv");
	const over = await summary(page).evaluate((el) => {
		const { right } = el.getBoundingClientRect();
		const all = [...el.querySelectorAll("[data-said] *, [data-said]")];
		return all.filter((one) => one.getBoundingClientRect().right > right)
			.length;
	});
	expect(over).toBe(0);
});

test("whoever is on the end of the turn when the files come is on it still", async ({
	page,
}) => {
	await open(page);
	for (const n of [1, 2]) await runs(page, n);
	await say(page, "Work");
	await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
	const heading = summary(page).getByRole("heading", { name: /^Stopped/ });
	await expect(heading).toBeVisible();
	const row = heading.getByRole("button");
	await row.focus();
	// And whoever reads further up meanwhile is not taken down to it.
	await page.setViewportSize({ width: 1280, height: 512 });
	const all = panel(page).getByRole("log");
	await expect(heading).toBeInViewport();
	await page.waitForTimeout(100);
	await all.evaluate((el) => el.scrollTo(0, 0));
	await expect(heading).not.toBeInViewport();
	await does(page, (service) => service.found(["a.csv"]));
	await expect(says(page).nth(1)).toHaveText("a.csv, changed");
	await page.waitForTimeout(200);
	expect(await all.evaluate((el) => el.scrollTop)).toBe(0);
	expect(
		await heading.evaluate((el) => el.contains(document.activeElement)),
	).toBe(true);
});

test.describe("a request", () => {
	test("that is allowed runs, and is recorded once the service told it", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toContainText("touch one.txt");
		await answer(page, "Allow once");
		await expect(card(page)).toHaveCount(0);
		await expect(turns(page)).toContainText("Done.");
		await expect(turns(page)).toContainText("You allowed this once");
		expect((await asked(page)).at(-1)).toEqual({
			route: "replyToRequest",
			rest: ["approval-1", { option: "allow-once" }],
		});
	});

	test("pressed twice is answered once", async ({ page }) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (service) => service.waits(true));
		await card(page).getByRole("button", { name: "Allow once" }).dblclick();
		await does(page, (service) => service.waits(false));
		await expect(card(page)).toHaveCount(0);
		const replies = (await asked(page)).filter(
			({ route }) => route === "replyToRequest",
		);
		expect(replies).toHaveLength(1);
	});

	test("whose answer takes a while says that it is on its way", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await does(page, (service) => service.waits(true));
		await answer(page, "Allow once");
		const words = card(page).locator("[data-slot=answers-say]");
		await expect(words).toHaveText("Your answer is on its way.");
		const once = card(page).getByRole("button", { name: "Allow once" });
		await expect(once).toHaveAttribute("aria-disabled", "true");
		// Another press says nothing else, and gives no other answer, also once the second is over in which every press waits.
		await page.waitForTimeout(1100);
		for (const name of ["Deny and stop", "Deny…"])
			await card(page).getByRole("button", { name }).click({ force: true });
		await expect(words).toHaveText("Your answer is on its way.");
		await expect(once).toBeVisible();
		await does(page, (service) => service.waits(false));
		await expect(card(page)).toHaveCount(0);
		await expect(turns(page)).toContainText("Done.");
		const replies = (await asked(page)).filter(
			({ route }) => route === "replyToRequest",
		);
		expect(replies.map(({ rest }) => rest[1])).toEqual([
			{ option: "allow-once" },
		]);
	});

	test("whose answer the service refuses stays, and can be answered again", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (service) =>
			service.breaks("replyToRequest", {
				status: 409,
				code: "refused",
				detail: "The runtime is busy.",
				record: null,
			}),
		);
		const once = card(page).getByRole("button", { name: "Allow once" });
		const place = await once.boundingBox();
		await answer(page, "Allow once");
		const words = card(page).locator("[data-slot=answers-say]");
		await expect(words).toHaveText(
			"Your answer did not reach the agent: The runtime is busy.",
		);
		// The card says it, and nothing else says it again.
		await expect(composer(page)).not.toContainText("The runtime is busy.");
		// It fits, and is no stop for the keyboard.
		await expect(words.locator("[tabindex]")).toHaveCount(0);
		// It stays, and nothing else comes under the pointer.
		expect(await once.boundingBox()).toEqual(place);
		await page.mouse.move(0, 0);
		await expect(words).toContainText("The runtime is busy.");
		// What was wrong with the last answer is gone with the next one, and not when that has been told.
		await does(page, (service) => service.waits(true));
		await answer(page, "Allow once");
		expect(await words.textContent()).not.toContain("busy");
		await does(page, (service) => service.waits(false));
		await expect(turns(page)).toContainText("Done.");
		await expect(card(page)).toHaveCount(0);
	});

	test("that a service refuses at length keeps its answers where they are", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (service) =>
			service.breaks("replyToRequest", {
				status: 409,
				code: "refused",
				detail: "The runtime is busy with something else. ".repeat(12),
				record: null,
			}),
		);
		const once = card(page).getByRole("button", { name: "Allow once" });
		const place = await once.boundingBox();
		await answer(page, "Allow once");
		await expect(card(page)).toContainText("The runtime is busy");
		expect(await once.boundingBox()).toEqual(place);
		// The keyboard gets to the end of it as well.
		const why = card(page).getByRole("group", {
			name: "Why your answer did not count",
		});
		// Not every browser stops at what scrolls by itself.
		await expect(why).toHaveAttribute("tabindex", "0");
		await why.focus();
		await page.keyboard.press("End");
		await expect
			.poll(() =>
				why.evaluate(
					(el) => el.scrollHeight - el.clientHeight - Math.round(el.scrollTop),
				),
			)
			.toBeLessThanOrEqual(1);
		// It is read out whole.
		await expect(page.locator("[data-slot=announcer]")).toContainText(
			"with something else. The runtime is busy with something else.",
		);
	});

	test("is not said to have no answer where nobody knows, and is over once that is told", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		// The service has the answer, its word for it is lost, and the window hears nothing of what came of it.
		await does(page, (service) => {
			service.tells(false);
			service.breaks("replyToRequest", undefined, true);
		});
		await answer(page, "Allow once");
		await expect(card(page)).toContainText(
			"Studio does not know whether your answer reached the agent",
		);
		await does(page, (service) => service.tells(true));
		await expect(card(page)).toHaveCount(0);
		await expect(turns(page)).toContainText("You allowed this once");
	});

	test("whose answer is told of a moment after a lost reply is not in doubt meanwhile", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (service) => {
			service.tells(false);
			service.breaks("replyToRequest", undefined, true);
		});
		await answer(page, "Allow once");
		// It is asked again, and refused: there is nothing to answer any more.
		const replies = async () =>
			(await asked(page)).filter(({ route }) => route === "replyToRequest");
		await expect
			.poll(async () => (await replies()).length, { intervals: [20] })
			.toBe(2);
		await page.waitForTimeout(400);
		await expect(card(page).locator("[data-slot=answers-say]")).toHaveText(
			"Your answer is on its way.",
		);
		await does(page, (service) => service.tells(true));
		await expect(card(page)).toHaveCount(0);
		await expect(turns(page)).toContainText("You allowed this once");
	});

	test("that somebody else answers gives the reason back that was being written", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await answer(page, "Deny…");
		await page.getByRole("textbox", { name: /why/i }).fill("Keep the old one");
		await does(page, (service) => {
			void service.routes.replyToRequest("session-1", "approval-1", {
				option: "allow-once",
			});
		});
		await expect(card(page)).toHaveCount(0);
		await expect(field(page)).toHaveText("Keep the old one");
	});

	test("answered while another answer is on its way takes nothing from that one", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Both touch a and touch b");
		await expect(card(page)).toContainText("touch a");
		await does(page, (service) => service.waits(true));
		await answer(page, "Deny…");
		await page.getByRole("textbox", { name: /why/i }).fill("Keep a");
		await page.keyboard.press("Enter");
		await card(page).getByRole("button", { name: "Next request" }).click();
		await expect(card(page)).toContainText("touch b");
		await answer(page, "Allow once");
		// The first one goes on saying so, and takes no second answer.
		await card(page).getByRole("button", { name: "Previous request" }).click();
		await expect(card(page)).toContainText("touch a");
		await expect(card(page).locator("[data-slot=answers-say]")).toHaveText(
			"Your answer is on its way.",
		);
		await does(page, (service) => service.waits(false));
		await expect(card(page)).toHaveCount(0);
		await expect(turns(page)).toContainText("Your reason: Keep a");
		await expect(field(page)).toHaveText("");
		const replies = (await asked(page)).filter(
			({ route }) => route === "replyToRequest",
		);
		expect(replies.map(({ rest }) => rest)).toEqual([
			["approval-1", { option: "deny", message: "Keep a" }],
			["approval-2", { option: "allow-once" }],
		]);
	});

	test("that the person has turned to stays in view when one before it is over", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Both touch a and touch b and touch c");
		const next = card(page).getByRole("button", { name: "Next request" });
		await next.click();
		await next.click();
		await expect(card(page)).toContainText("touch c");
		await does(page, (service) => {
			void service.routes.replyToRequest("session-1", "approval-1", {
				option: "allow-once",
			});
		});
		await expect(card(page)).toContainText("2 of 2");
		await expect(card(page)).toContainText("touch c");
	});

	test("whose answer the runtime did not take comes back, and that is said once", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (service) => service.takesNoAnswer());
		await answer(page, "Allow once");
		await expect(card(page)).toContainText(
			"Your answer did not reach the agent: The runtime did not take it.",
		);
		await expect(card(page).locator("[data-card-body]")).not.toContainText(
			"did not reach",
		);
		// The pointer rests where it pressed, on a card that was drawn anew under it: nobody has pointed at anything since.
		await page.waitForTimeout(800);
		await expect(card(page)).toContainText("did not reach the agent");
		await card(page).getByRole("button", { name: "Deny…" }).hover();
		await expect(card(page)).not.toContainText("did not reach the agent");
		await answer(page, "Allow once");
		await expect(turns(page)).toContainText("Done.");
	});

	test("whose answer arrived, with only the reply to it lost, is over: a reason comes back once, or went along", async ({
		page,
	}) => {
		await open(page);
		const deny = async (how: "Deny" | "Deny and stop", why: string) => {
			await say(page, "Run touch one.txt");
			await expect(card(page)).toBeVisible();
			await does(page, (service) =>
				service.breaks("replyToRequest", undefined, true),
			);
			await answer(page, "Deny…");
			await page.getByRole("textbox", { name: /reason|why/i }).fill(why);
			// Only a denial takes a reason along.
			if (how === "Deny and stop") await answer(page, "Back");
			await answer(page, new RegExp(`^${how}$`));
			await expect(card(page)).toHaveCount(0);
			// It is asked again, and refused: the request does not wait any more.
			await page.waitForTimeout(1000);
			await expect(composer(page)).not.toContainText("your answer");
		};
		await deny("Deny and stop", "Use the other folder");
		await expect(field(page)).toHaveText("Use the other folder");
		await field(page).fill("");
		await deny("Deny", "Keep it");
		await expect(field(page)).toHaveText("");
		await expect(turns(page).last()).toContainText("Your reason: Keep it");
	});

	test("that is denied takes the reason along", async ({ page }) => {
		await open(page);
		await say(page, "Run rm -r results");
		await answer(page, "Deny…");
		await page.getByRole("textbox", { name: /reason|why/i }).fill("Keep them");
		await page.keyboard.press("Enter");
		await expect(turns(page)).toContainText("Then I leave it.");
		await expect(turns(page)).toContainText("You denied this");
		await expect(turns(page)).toContainText("Keep them");
	});

	test("allowed for the session is not asked again, and can be revoked", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await card(page)
			.getByRole("button", { name: /session/ })
			.click();
		await expect(turns(page)).toContainText("Done.");
		await say(page, "Run touch one.txt");
		await expect(turns(page)).toHaveCount(2);
		await turns(page)
			.nth(1)
			.getByRole("button", { name: /^Ran 1 command/ })
			.click();
		await expect(turns(page).nth(1)).toContainText(
			"Allowed by your session approval",
		);
		await limits(page).click();
		await page.getByRole("menuitem", { name: /Permissions/ }).click();
		await page.getByRole("button", { name: /^Revoke/ }).click();
		await expect(page.getByRole("button", { name: /^Revoke/ })).toHaveCount(0);
		await page.keyboard.press("Escape");
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
	});

	test("with a question is answered from the message box, and ends its turn", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Whisper which colour");
		await expect(card(page)).toContainText("Which colour?");
		await page.waitForTimeout(1100);
		const heard = await hears(page);
		await say(page, "Blue, as before");
		await expect(turns(page)).toHaveCount(2);
		await expect(turns(page).nth(1)).toContainText(
			"You wrote: Blue, as before",
		);
		// It is told as answered, and nobody hears that they stopped it.
		const first = turns(page).first();
		await expect(first).toContainText("You answered with your next message");
		await expect(first).toContainText("Ended with your answer");
		await expect.poll(heard).toContain("Ended with your answer");
		expect((await heard()).join()).not.toContain("Stopped");
		const routes = (await asked(page)).map(({ route }) => route);
		expect(routes).toEqual(["sendMessage", "replyToRequest", "sendMessage"]);
	});
});

test.describe("a question with choices", () => {
	test("is answered by a press on one, and its turn goes on", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Choose which colour");
		await expect(card(page)).toContainText("Which colour?");
		// What can be chosen is said once.
		await expect(card(page).getByText("As in the last figure")).toHaveCount(1);
		await expect(field(page)).toHaveAttribute(
			"placeholder",
			"Or write another answer…",
		);
		const blue = card(page).getByRole("button", { name: /^Blue/ });
		// Whoever types on as it comes presses nothing.
		const at = await blue.boundingBox();
		if (!at) throw new Error("it is not drawn");
		await page.mouse.click(at.x + 20, at.y + 10);
		await expect(card(page)).toContainText("Too early");
		await page.waitForTimeout(1100);
		await page.mouse.dblclick(at.x + 20, at.y + 10);
		await expect(card(page)).toHaveCount(0);
		await expect(turns(page)).toHaveCount(1);
		await expect(turns(page)).toContainText("You answered “Blue”");
		await expect(turns(page)).toContainText("Done.");
		expect((await asked(page)).slice(1)).toEqual([
			{
				route: "replyToRequest",
				rest: ["approval-1", { option: "allow-once", answers: { it: "Blue" } }],
			},
		]);
	});

	for (const [height, seen] of [
		[560, [/^Blue/, /^Grey/]],
		// So low that the card scrolls: what is asked leaves room for the first of them.
		[380, [/^Blue/]],
	] as const)
		test(`is cut before its choices are, where it is long, in a window ${height} px high`, async ({
			page,
		}) => {
			await open(page);
			await page.setViewportSize({ width: 1280, height });
			await say(page, `Choose ${"one of many long words ".repeat(90)}`);
			await expect(card(page)).toContainText("one of many");
			await page.waitForTimeout(300);
			for (const name of seen)
				await expect(card(page).getByRole("button", { name })).toBeInViewport({
					ratio: 1,
				});
			await expect(card(page)).toContainText(/\d+ more lines/);
		});

	test("takes another answer in the message box, and its turn goes on", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Choose which colour");
		await expect(card(page)).toContainText("Which colour?");
		await page.waitForTimeout(1100);
		await say(page, "Green");
		await expect(turns(page)).toContainText("You answered “Green”");
		await expect(card(page)).toHaveCount(0);
		await expect(turns(page)).toHaveCount(1);
		await expect(turns(page)).not.toContainText("Ended with your answer");
		expect(
			(await asked(page))
				.filter(({ route }) => route === "replyToRequest")
				.map(({ rest }) => rest.at(-1)),
		).toEqual([{ option: "allow-once", answers: { it: "Green" } }]);
	});

	test("keeps the choice where the answer did not arrive", async ({ page }) => {
		await open(page);
		await say(page, "Choose which colour");
		await does(page, (service) =>
			service.breaks("replyToRequest", {
				status: 422,
				code: "refused",
				detail: "Not now.",
				record: null,
			}),
		);
		await page.waitForTimeout(1100);
		await card(page).getByRole("button", { name: /^Grey/ }).click();
		await expect(card(page)).toContainText("did not reach the agent");
		await card(page).getByRole("button", { name: /^Grey/ }).click();
		await expect(turns(page)).toContainText("You answered “Grey”");
	});
});

for (const [asks, name] of [
	["Choose which colour", /^Grey/],
	["Ask which colour", undefined],
] as const)
	test(`while an answer is on its way another one waits in the message box: ${asks}`, async ({
		page,
	}) => {
		await open(page);
		await say(page, asks);
		await expect(card(page)).toContainText("Which colour?");
		await page.waitForTimeout(1100);
		await does(page, (service) => service.waits(true));
		if (name) await card(page).getByRole("button", { name }).click();
		else await say(page, "Grey");
		await field(page).fill("Green");
		const send = panel(page).getByRole("button", { name: "Send" });
		await expect(send).toHaveAccessibleDescription(
			"Your answer is on its way to the agent.",
		);
		await field(page).press("Enter");
		await page.waitForTimeout(200);
		await expect(field(page)).toHaveValue("Green");
		await does(page, (service) => service.waits(false));
		await expect(turns(page)).toContainText("You answered “Grey”");
		await expect(field(page)).toHaveValue("Green");
		const replies = (await asked(page)).filter(
			({ route }) => route === "replyToRequest",
		);
		expect(replies).toHaveLength(1);
	});

test("the menu of + that went with its button does not open by itself as the next request comes", async ({
	page,
}) => {
	// So high that the box is one row while a request waits, and has all its rows without one.
	await openShell(page, { width: 1280, height: 500, service: "steer" });
	await expect(field(page)).toBeVisible();
	const plus = composer(page).locator("[data-slot=attach]");
	const menu = page.getByRole("menu");
	await elsewhere(page, "Both touch one.txt and touch two.txt");
	await expect(card(page)).toBeVisible();
	await plus.click();
	await expect(menu).toHaveCount(1);
	// Another window answers.
	await does(page, (service) => {
		for (const id of ["approval-1", "approval-2"])
			void service.routes.replyToRequest(service.id, id, { option: "deny" });
	});
	await expect(card(page)).toHaveCount(0);
	await expect(plus).toHaveCount(0);
	await expect(menu).toHaveCount(0);
	await field(page).click();
	await page.keyboard.type("Then ");
	await elsewhere(page, "Run touch three.txt", "again");
	await expect(card(page)).toBeVisible();
	await expect(plus).toBeVisible();
	await page.waitForTimeout(300);
	await expect(menu).toHaveCount(0);
	await expect(field(page)).toBeFocused();
});

/** Somebody else's message: nothing is written in the box of this window for it. */
const elsewhere = (page: Page, text: string, id = "elsewhere") =>
	page.evaluate(
		([text, message_id]) =>
			void window.shellDev?.service?.routes.sendMessage("session-1", {
				message_id,
				text,
			}),
		[text, id],
	);
const replies = async (page: Page) =>
	(await asked(page))
		.filter(({ route }) => route === "replyToRequest")
		.map(({ rest }) => (rest.at(-1) as { answers?: { it?: string } }).answers);

test("the entries of an open menu stay where they are while a turn begins or ends, and while another window allows more", async ({
	page,
}) => {
	await open(page);
	const menu = page.getByRole("menu");
	const places = () =>
		menu
			.locator("[role^=menuitem]")
			.evaluateAll((all) =>
				all.map((one) => Math.round(one.getBoundingClientRect().top)),
			);
	/** Under an open menu nothing else has a role. */
	const live = page.locator("[data-slot=live-line]");
	const rests = async (had: number[]) => {
		// What is drawn after this has been told is drawn by now.
		await page.waitForTimeout(200);
		expect(await places()).toEqual(had);
	};

	for (const [name, button] of [
		["model", panel(page).getByRole("button", { name: /^Model: / })],
		["limits", limits(page)],
	] as const) {
		await button.click();
		const had = await places();
		expect(had.length).toBeGreaterThan(1);
		await elsewhere(page, "Work", name);
		await expect(live).toContainText("sleep 60");
		await rests(had);
		await does(page, (service) => void service.finish());
		await expect(live).toHaveCount(0);
		await rests(had);
		await page.keyboard.press("Escape");
	}

	await say(page, "Run touch one.txt");
	await expect(card(page)).toBeVisible();
	await limits(page).click();
	const note = menu.getByText(/network/);
	await expect(note).toHaveText("Commands cannot use the network");
	const had = await places();
	await does(page, (service) => {
		void service.routes.replyToRequest("session-1", "approval-1", {
			option: "allow-session",
		});
	});
	await expect(card(page)).toHaveCount(0);
	await expect(menu).toContainText("1 exception");
	// It says what holds now, and in no more room.
	await expect(note).toHaveText(
		"Commands reach the network only where you allowed it",
	);
	await rests(had);
});

test("an answer that had arrived after all goes from the box also where more was written after it", async ({
	page,
}) => {
	await open(page);
	await elsewhere(page, "Ask which colour");
	await expect(card(page)).toBeVisible();
	await page.waitForTimeout(1200);
	await does(page, (service) =>
		service.breaks("replyToRequest", undefined, true),
	);
	await say(page, "Blue");
	await field(page).pressSequentially("And larger letters");
	await expect(turns(page)).toContainText("You answered “Blue”");
	await page.waitForTimeout(2500);
	await expect(field(page)).toHaveValue("And larger letters");
	await expect(composer(page)).not.toContainText("Not sent");
});

test("an answer that comes back while another question is shown is not given to that one unasked", async ({
	page,
}) => {
	await open(page);
	await elsewhere(page, "Ask which colour");
	await expect(card(page)).toBeVisible();
	await page.waitForTimeout(1200);
	await does(page, (service) => service.takesNoAnswer(1500));
	await say(page, "Blue");
	await page.waitForTimeout(100);
	await does(page, (service) => service.asks("which shape"));
	await expect(card(page)).toContainText("Which shape?");
	await expect(field(page)).toHaveValue("Blue");
	await expect(composer(page)).toContainText(
		"This was your answer to another request",
	);
	await page.waitForTimeout(1200);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText(
		"Not sent: the agent asks a question.",
	);
	expect(await replies(page)).toEqual([{ it: "Blue" }]);
	await expect(field(page)).toHaveValue("Blue");
});

test("two answers that both came back are given to neither question unasked", async ({
	page,
}) => {
	await open(page);
	await elsewhere(page, "Ask which colour");
	await expect(card(page)).toBeVisible();
	await page.waitForTimeout(1200);
	await does(page, (service) => service.takesNoAnswer(3500));
	await say(page, "Blue");
	await page.waitForTimeout(100);
	await does(page, (service) => service.asks("which shape"));
	await expect(card(page)).toContainText("Which shape?");
	await page.waitForTimeout(1200);
	await does(page, (service) => service.takesNoAnswer(300));
	await say(page, "A stem");
	// On a slow machine both can be back at once, and then it is the other question that is asked again.
	await expect(field(page)).toHaveValue("Blue\nA stem");
	await expect(card(page)).toContainText(/Which (?:shape|colour)\?/);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText(
		"Not sent: the agent asks a question.",
	);
	expect(await replies(page)).toEqual([{ it: "Blue" }, { it: "A stem" }]);
	await expect(field(page)).toHaveValue("Blue\nA stem");
});

test("of an answer that is back at its own question only the card speaks", async ({
	page,
}) => {
	await open(page);
	await elsewhere(page, "Ask which colour");
	await expect(card(page)).toBeVisible();
	await page.waitForTimeout(1200);
	await does(page, (service) => service.takesNoAnswer(300));
	await say(page, "Blue");
	await expect(field(page)).toHaveValue("Blue");
	await expect(card(page)).toContainText("did not reach the agent");
	await expect(composer(page)).not.toContainText("another request");
});

for (const [draft, keys, left] of [
	// Without a space between its words.
	["把图放大一点", ["End", "ArrowLeft", "ArrowLeft", "很"], "把图放大很一点"],
	// Nothing at its two ends is as it was, and it is the same message all the same.
	["enlarge", ["Home", "Delete", "E", "End", "!"], "Enlarge!"],
] as const)
	test(`a draft is the one that was begun before the question also where it was changed: ${draft}`, async ({
		page,
	}) => {
		await open(page);
		await field(page).fill(draft);
		await elsewhere(page, "Ask which colour");
		await expect(card(page)).toBeVisible();
		await page.waitForTimeout(1200);
		for (const key of keys)
			if (key === "很") await field(page).pressSequentially(key);
			else await field(page).press(key);
		await expect(field(page)).toHaveValue(left);
		await field(page).press("Enter");
		await expect(composer(page)).toContainText("Not sent:");
		expect(await replies(page)).toEqual([]);
	});

const strip = (page: Page) => page.locator("[data-slot=composer-one-row]");
for (const [text, line] of [
	// What its card says of a secret has no room there.
	["Whisper your password", "Codex asks a question"],
	[
		"Ask which of the 104\u202fnt ones” Studio needs",
		"Codex asks: “Which of the 104 nt ones' Studio needs?”",
	],
] as const)
	test(`while the canvas is shown the line over the message box says whose words they are: ${line}`, async ({
		page,
	}) => {
		await openShell(page, { width: 640, height: 512, service: "steer" });
		await expect(strip(page)).toBeVisible();
		await elsewhere(page, text);
		await expect(strip(page)).toContainText(line);
		await expect(strip(page)).not.toContainText("password");
		if (text.startsWith("Whisper")) return;
		// The card would say what became of an answer, and is out of sight.
		await does(page, (service) =>
			service.breaks("replyToRequest", {
				status: 422,
				code: "refused",
				detail: "Not now.",
				record: null,
			}),
		);
		await page.waitForTimeout(1200);
		const box = strip(page).getByRole("textbox");
		await box.fill("Blue");
		await box.press("Enter");
		await expect(box).toHaveValue("Blue");
		await expect(strip(page)).toContainText(
			"Your answer did not reach the agent: Not now.",
		);
	});

test("while the canvas is shown the line over the message box says first that another request waits", async ({
	page,
}) => {
	await openShell(page, { width: 640, height: 512, service: "steer" });
	await expect(strip(page)).toBeVisible();
	await elsewhere(page, "Ask which colour");
	await expect(strip(page)).toContainText("Codex asks: “Which colour?”");
	await expect(strip(page)).not.toContainText("1 of");
	await does(page, (service) => service.asks("which shape"));
	await expect(strip(page)).toContainText(
		"1 of 2 · Codex asks: “Which colour?”",
	);
});

test("several questions at once are answered by the same words, each of them", async ({
	page,
}) => {
	await open(page);
	await say(page, "Quiz which colour");
	await expect(card(page)).toContainText("Codex asks 2 questions");
	await page.waitForTimeout(1100);
	await say(page, "Blue, for it is calm");
	await expect(turns(page)).toContainText(
		"You answered “Blue, for it is calm”",
	);
	await expect(turns(page)).toHaveCount(1);
	const said = "Blue, for it is calm";
	expect(
		(await asked(page))
			.filter(({ route }) => route === "replyToRequest")
			.map(({ rest }) => rest.at(-1)),
	).toEqual([{ option: "allow-once", answers: { it: said, why: said } }]);
});

test.describe("an answer in words", () => {
	const asks = async (page: Page) => {
		await open(page);
		await say(page, "Ask which colour");
		await expect(card(page)).toContainText("Which colour?");
		await page.waitForTimeout(1100);
	};
	test("is in the message box again where the agent did not take it, and goes as one from there", async ({
		page,
	}) => {
		await asks(page);
		await does(page, (service) =>
			service.breaks("replyToRequest", {
				status: 422,
				code: "refused",
				detail: "Not now.",
				record: null,
			}),
		);
		await say(page, "Blue, as before");
		await expect(card(page)).toContainText("did not reach the agent");
		await expect(field(page)).toHaveValue("Blue, as before");
		// Said once, on the card.
		await expect(composer(page)).not.toContainText("Not sent");
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You answered “Blue, as before”");
		await expect(field(page)).toHaveValue("");
		await expect(turns(page)).toHaveCount(1);
	});

	test("that arrived after all is no draft any more, and one that was changed is", async ({
		page,
	}) => {
		for (const [more, left] of [
			["", ""],
			[" or grey", "Blue or grey"],
		]) {
			await asks(page);
			// The agent has it, and nobody hears of that.
			await does(page, (service) => {
				service.tells(false);
				for (let i = 0; i < 3; i++)
					service.breaks("replyToRequest", undefined, true);
			});
			await say(page, "Blue");
			await expect(field(page)).toHaveValue("Blue", { timeout: 15_000 });
			await field(page).press("End");
			await field(page).pressSequentially(more);
			await does(page, (service) => service.tells(true));
			await expect(turns(page)).toContainText("You answered “Blue”");
			await expect(card(page)).toHaveCount(0);
			await expect(field(page)).toHaveValue(left);
			await expect(composer(page)).not.toContainText("Not sent");
		}
	});

	test("that Studio lost on its way is back, though it was told as given", async ({
		page,
	}) => {
		await asks(page);
		await does(page, (service) => service.takesNoAnswer(1500));
		await say(page, "Blue");
		await expect(field(page)).toHaveValue("");
		// The service stops with the answer in its hands. What waited is over, and nobody has the answer.
		await does(page, (service) => service.restart());
		await expect(field(page)).toHaveValue("Blue", { timeout: 15_000 });
		await expect(composer(page)).toContainText(
			"Not sent: the question was over already",
		);
	});

	test("goes out once, however fast Enter is pressed again", async ({
		page,
	}) => {
		await asks(page);
		await field(page).fill("Grey");
		await field(page).evaluate((el) => {
			const enter = { key: "Enter", bubbles: true, cancelable: true };
			for (let n = 0; n < 2; n++)
				el.dispatchEvent(new KeyboardEvent("keydown", enter));
		});
		await expect(turns(page)).toContainText("You answered “Grey”");
		await expect(field(page)).toHaveValue("");
		await expect(composer(page)).not.toContainText("Not sent");
		expect(
			(await asked(page)).filter(({ route }) => route === "replyToRequest"),
		).toHaveLength(1);
	});

	test("says on Send what it does to the turn, and in the record all that was written", async ({
		page,
	}) => {
		const send = panel(page).getByRole("button", { name: "Send" });
		await asks(page);
		const words =
			"Blue, as in the last figure, and grey for all that has no family.";
		await field(page).fill(words);
		await expect(send).toHaveAccessibleDescription("Send your answer");
		await field(page).press("Enter");
		const record = turns(page).first();
		await expect(record).toContainText("You answered this");
		await expect(record).toContainText(`“${words}”`);
		// A secret has no place in what is written down of an answer.
		await open(page);
		await say(page, "Whisper which colour");
		await expect(card(page)).toContainText("Which colour?");
		await field(page).fill("Blue");
		await expect(send).toHaveAccessibleDescription(
			"Send your answer. It ends this turn.",
		);
	});

	test("comes back with a word on it where the question was over already", async ({
		page,
	}) => {
		await asks(page);
		// Another window has answered, and this one has not heard of it yet.
		await does(page, (service) => {
			service.tells(false);
			void service.routes.replyToRequest(service.id, "approval-1", {
				option: "allow-once",
				answers: { it: "Grey" },
			});
		});
		await say(page, "Blue");
		await expect(field(page)).toHaveValue("Blue");
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toContainText("You answered “Grey”");
		await expect(field(page)).toHaveValue("Blue");
		await expect(composer(page)).toContainText(
			"Not sent: the question was over already",
		);
	});
});

test("an answer that could not be sent is told as one only once it is, and a turn that was stopped never", async ({
	page,
}) => {
	const first = turns(page).first();
	const STOPPED = "Not answered in this turn";
	const ANSWERED = "You answered with your next message";
	await open(page);
	await say(page, "Whisper which colour");
	await expect(card(page)).toContainText("Which colour?");
	await page.waitForTimeout(1100);
	await does(page, (service) =>
		service.breaks("sendMessage", {
			status: 422,
			code: "refused",
			detail: "Too long.",
			record: null,
		}),
	);
	await say(page, "Blue");
	await expect(composer(page)).toContainText("Not sent");
	await expect(first).toContainText(STOPPED);
	await expect(first).toContainText("Stopped by you");
	// Also with other words it is the answer that begins the next turn.
	await say(page, "Light blue");
	await expect(turns(page)).toHaveCount(2);
	await expect(first).toContainText(ANSWERED);
	await expect(first).toContainText("Ended with your answer");
	// Its record has the question, and nothing more.
	await first.getByRole("button", { name: /Which colour/ }).click();
	// What is said after that answers nothing.
	await say(page, "Whisper which shape");
	const third = turns(page).nth(2);
	await expect(card(page)).toContainText("Which shape?");
	await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
	await expect(third).toContainText("Stopped by you");
	await say(page, "Fold it");
	await expect(turns(page)).toHaveCount(4);
	await page.waitForTimeout(200);
	await expect(third).toContainText(STOPPED);
	await expect(third).toContainText("Stopped by you");
	await expect(third).not.toContainText(ANSWERED);
	// The two tries of the answer have the question's ID, and no other message has it.
	const ids = (await asked(page))
		.filter(({ route }) => route === "sendMessage")
		.map(
			({ rest: [message] }) => (message as { message_id: string }).message_id,
		);
	expect(ids.map((id) => id.startsWith("answer:"))).toEqual([
		false,
		true,
		true,
		false,
		false,
	]);
});

test("of two requests it is the question on the screen that a message answers", async ({
	page,
}) => {
	await open(page);
	await say(page, "Own Figure-2");
	await expect(card(page)).toContainText("Figure-2");
	// Studio's own question outlives a turn that has come to its end.
	await does(page, (service) => service.finish());
	await expect(turns(page)).toContainText("Done");
	await say(page, "Whisper which colour");
	await expect(turns(page)).toHaveCount(2);
	await panel(page).getByRole("button", { name: "Next request" }).click();
	await expect(card(page)).toContainText("Which colour?");
	await page.waitForTimeout(1100);
	await say(page, "Blue");
	await expect(turns(page)).toHaveCount(3);
	await expect(turns(page).nth(1)).toContainText(
		"You answered with your next message",
	);
	await expect(turns(page).nth(1)).toContainText("Ended with your answer");
});

test("while the answer is on its way the turn that asked is not told as stopped", async ({
	page,
}) => {
	await open(page);
	await say(page, "Whisper which colour");
	await expect(card(page)).toContainText("Which colour?");
	await page.waitForTimeout(1100);
	// Everything that is told of the first turn from here on.
	const told = await turns(page)
		.first()
		.evaluateHandle((turn) => {
			const told: string[] = [];
			const looks = () => told.push(turn.textContent ?? "");
			new MutationObserver(looks).observe(turn, {
				childList: true,
				subtree: true,
				characterData: true,
			});
			return told;
		});
	await does(page, (service) => {
		service.delay = 400;
	});
	await say(page, "Blue");
	await expect(turns(page).first()).toContainText("Ended with your answer");
	await expect(turns(page)).toHaveCount(2);
	const all = (await told.jsonValue()).join("\n");
	expect(all).toContain("Ended with your answer");
	expect(all).not.toContain("Stopped by you");
});

test("a message that answers a question is back where the answer did not arrive", async ({
	page,
}) => {
	await open(page);
	await say(page, "Whisper which colour");
	await expect(card(page)).toContainText("Which colour?");
	await page.waitForTimeout(1100);
	await does(page, (service) =>
		service.breaks("replyToRequest", {
			status: 409,
			code: "refused",
			detail: "The runtime is busy.",
			record: null,
		}),
	);
	await say(page, "Blue");
	await expect(field(page)).toHaveText("Blue");
	await expect(composer(page)).toContainText(
		"Not sent: your answer did not end the turn",
	);
	await expect(card(page)).toContainText("Which colour?");
	// They know the question: one press sends it again, and it goes once.
	await field(page).press("Enter");
	await expect(turns(page)).toHaveCount(2);
	await expect(turns(page).nth(1)).toContainText("You wrote: Blue");
	await expect(field(page)).toHaveText("");
});

test.describe("a turn", () => {
	test("that is stopped says who stopped it", async ({ page }) => {
		await open(page);
		await say(page, "Work");
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(turns(page)).toContainText("Stopped by you");
	});

	test("that could not be stopped goes on, and says so", async ({ page }) => {
		await open(page);
		await say(page, "Work");
		await expect(
			panel(page).getByRole("button", { name: "Stop" }),
		).toBeVisible();
		await does(page, (service) => service.breaks("interruptSession"));
		await field(page).fill("Then plot them");
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(composer(page)).toContainText(
			"The turn still runs. Studio does not know whether your Stop arrived.",
		);
		// Nothing has become of what is written.
		await expect(composer(page)).not.toContainText("Not sent");
		// It is not asked again by itself: by then another turn may have begun.
		await page.waitForTimeout(900);
		expect(
			(await asked(page)).filter(({ route }) => route === "interruptSession"),
		).toHaveLength(1);
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(turns(page)).toContainText("Stopped by you");
	});

	test("that fails says so in the runtime's words, and is tried again once however often that is pressed", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Fail");
		await expect(turns(page)).toContainText("The model is overloaded.");
		await does(page, (service) => service.waits(true));
		await turns(page).getByRole("button", { name: "Retry" }).dblclick();
		await does(page, (service) => service.waits(false));
		await expect(turns(page)).toHaveCount(2);
		await page.waitForTimeout(700);
		await expect(turns(page)).toHaveCount(2);
		expect(await asked(page)).toHaveLength(2);
	});
});

test.describe("a message while a turn runs", () => {
	test("goes to the turn where the runtime takes it", async ({ page }) => {
		await open(page, "steer");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await say(page, "Only the loops");
		await expect(turns(page).first()).toContainText("Only the loops");
		await expect(turns(page)).toHaveCount(1);
	});

	test("is held where it does not, and two of them come back as one", async ({
		page,
	}) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await say(page, "First after");
		await expect(held(page)).toContainText("First after");
		await say(page, "Second after");
		await expect(held(page)).toContainText("Second after");
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(turns(page)).toContainText("Stopped by you");
		await expect(field(page)).toContainText("First after");
		await expect(field(page)).toContainText("Second after");
		await expect(composer(page)).toContainText(
			"Not sent: the turn was stopped",
		);
	});
});

test.describe("a message that is taken back", () => {
	for (const late of [false, true])
		test(`is there again, also where the reply to that is lost${late ? " and it is told later" : ""}`, async ({
			page,
		}) => {
			await open(page, "none");
			await say(page, "Work");
			await expect(turns(page)).toHaveCount(1);
			await say(page, "First after");
			await expect(held(page)).toContainText("First after");
			await does(page, (service) =>
				service.breaks("withdrawMessage", undefined, true),
			);
			if (late) await does(page, (service) => service.tells(false));
			await held(page).getByRole("button", { name: "Edit" }).click();
			if (late) {
				// After the second try, which is refused: the message is not held any more.
				await page.waitForTimeout(1200);
				await does(page, (service) => service.tells(true));
			}
			await expect(field(page)).toHaveText("First after");
			await expect(held(page)).toHaveCount(0);
			await expect(composer(page)).not.toContainText("still held");
		});

	test("by two presses is there once", async ({ page }) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await say(page, "First after");
		await expect(held(page)).toContainText("First after");
		await does(page, (service) => service.waits(true));
		await held(page).getByRole("button", { name: "Edit" }).dblclick();
		await does(page, (service) => service.waits(false));
		await expect(field(page)).toHaveText("First after");
		await page.waitForTimeout(700);
		await expect(field(page)).toHaveText("First after");
		expect((await asked(page)).at(-1)?.route).toBe("withdrawMessage");
	});

	test("too late says that it was sent", async ({ page }) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await say(page, "First after");
		await expect(held(page)).toContainText("First after");
		await does(page, (service) => {
			// The turn ends in the moment in which the person presses.
			service.tells(false);
			service.finish();
		});
		await held(page).getByRole("button", { name: "Withdraw" }).click();
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toHaveCount(2);
		await expect(composer(page)).toContainText(
			"The message was sent before you took it back",
		);
		await expect(field(page)).toHaveText("");
	});
});

test.describe("a message that does not arrive", () => {
	test("is asked about again with the same ID, and goes once", async ({
		page,
	}) => {
		await open(page);
		// The service took it, and its answer was lost.
		await does(page, (service) =>
			service.breaks("sendMessage", undefined, true),
		);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await page.waitForTimeout(900);
		await expect(turns(page)).toHaveCount(1);
		const ids = (await asked(page)).map(
			({ rest }) => (rest[0] as { message_id: string }).message_id,
		);
		expect(new Set(ids).size).toBe(1);
	});

	test("is back in the box, with what is known of it", async ({ page }) => {
		await open(page);
		await does(page, (service) =>
			service.breaks("sendMessage", {
				status: 409,
				code: "refused",
				detail: "Codex is not signed in.",
				record: null,
			}),
		);
		await say(page, "Hello");
		await expect(field(page)).toHaveText("Hello");
		await expect(composer(page)).toContainText(
			"Not sent: Codex is not signed in.",
		);
	});

	for (const late of [false, true])
		test(`and that the service gives back comes back once${late ? ", also where that is told later" : ""}`, async ({
			page,
		}) => {
			await open(page);
			if (late) await does(page, (service) => service.tells(false));
			await does(page, (service) => service.losesMessage());
			await say(page, "Run the long job");
			await page.waitForTimeout(late ? 1800 : 300);
			if (late) await does(page, (service) => service.tells(true));
			await expect(field(page)).toHaveText("Run the long job");
			await page.waitForTimeout(200);
			await expect(field(page)).toHaveText("Run the long job");
			await expect(composer(page)).toContainText(
				"The agent may have this message already",
			);
		});

	test("and is told of a moment later is waited for, and does not come back", async ({
		page,
	}) => {
		await open(page);
		await does(page, (service) => {
			service.tells(false);
			for (let i = 0; i < 3; i++)
				service.breaks("sendMessage", undefined, true);
		});
		await say(page, "Hello");
		// All three tries have gone by then.
		await expect
			.poll(async () => (await asked(page)).length, { intervals: [20] })
			.toBe(3);
		await page.waitForTimeout(400);
		await expect(field(page)).toHaveText("");
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toContainText("You wrote: Hello");
		await expect(field(page)).toHaveText("");
	});

	test("may have gone where a try without an answer was followed by a refusal", async ({
		page,
	}) => {
		await open(page);
		await does(page, (service) => {
			service.breaks("sendMessage");
			service.breaks("sendMessage", {
				status: 409,
				code: "refused",
				detail: "Codex is not signed in.",
				record: null,
			});
		});
		await say(page, "Hello");
		await expect(field(page)).toHaveText("Hello");
		await expect(composer(page)).toContainText(
			"Not sent again: Codex is not signed in. The agent may have this message already",
		);
		await expect(composer(page)).not.toContainText("Not sent:");
	});

	test("and that turns out to have gone is not left in the box to be sent again", async ({
		page,
	}) => {
		await open(page);
		const lost = () =>
			does(page, (service) => {
				service.tells(false);
				for (let i = 0; i < 3; i++)
					service.breaks("sendMessage", undefined, true);
			});
		await lost();
		await say(page, "Hello");
		await expect(composer(page)).toContainText("may have this message");
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toContainText("You wrote: Hello");
		await expect(field(page)).toHaveText("");
		// What the person has written to it since stays theirs, with what is known now.
		await lost();
		await say(page, "Hello again");
		await expect(composer(page)).toContainText("may have this message");
		await field(page).press("End");
		await field(page).pressSequentially(", and more");
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toHaveCount(2);
		await expect(field(page)).toHaveText("Hello again, and more");
		await expect(composer(page)).toContainText(
			"The agent has this message already, as you sent it.",
		);
	});

	test("may have gone where nobody ever answered", async ({ page }) => {
		await open(page);
		await does(page, (service) => {
			for (let i = 0; i < 3; i++) service.breaks("sendMessage");
		});
		await say(page, "Hello");
		await expect(field(page)).toHaveText("Hello");
		await expect(composer(page)).toContainText(
			"The agent may have this message already",
		);
	});
});

test("a window that is told nothing any more says so, and goes on", async ({
	page,
}) => {
	await open(page);
	await say(page, "First");
	await expect(turns(page)).toHaveCount(1);
	await does(page, (service) => service.disconnect());
	await expect(composer(page)).toContainText("What you see may be out of date");
	await expect(
		page.getByRole("status").filter({ hasText: "out of date" }),
	).toHaveCount(1);
	await does(page, (service) => {
		void service.routes.sendMessage("session-1", {
			message_id: "from elsewhere",
			text: "Meanwhile",
		});
	});
	// It fails once more: the button stays, and so does whoever pressed it.
	await does(page, (service) => service.breaks("followSession"));
	const again = composer(page).getByRole("button", { name: "Try again" });
	await again.focus();
	await page.keyboard.press("Enter");
	await expect
		.poll(
			async () =>
				(await does(
					page,
					(service) =>
						service.asked.filter(({ route }) => route === "followSession")
							.length as never,
				)) as unknown,
		)
		.toBe(2);
	await expect(again).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(turns(page)).toHaveCount(2);
	await expect(composer(page)).not.toContainText("out of date");
	// The button has gone, and whoever pressed it writes next.
	await expect(field(page)).toBeFocused();
});

test("a service that has started again leaves nothing waiting, and the next message goes on", async ({
	page,
}) => {
	await open(page);
	await say(page, "Run touch one.txt");
	await expect(card(page)).toBeVisible();
	await does(page, (service) => service.restart());
	await expect(card(page)).toHaveCount(0);
	await expect(turns(page)).toContainText("Interrupted");
	await expect(composer(page)).not.toContainText("out of date");
	await say(page, "Second");
	await expect(turns(page)).toHaveCount(2);
	await expect(turns(page).nth(1)).toContainText("You wrote: Second");
	await expect(field(page)).toHaveText("");
});

test("a message to a service that has started again without the window knowing goes there too", async ({
	page,
}) => {
	await open(page);
	await say(page, "First");
	await expect(turns(page)).toHaveCount(1);
	await does(page, (service) => {
		service.tells(false);
		service.restart();
	});
	await say(page, "Second");
	await does(page, (service) => service.tells(true));
	await expect(turns(page)).toHaveCount(2);
	await expect(turns(page).nth(1)).toContainText("You wrote: Second");
	await expect(field(page)).toHaveText("");
});

test("a message to a closed session opens it again", async ({ page }) => {
	await open(page);
	await say(page, "First");
	await expect(turns(page)).toHaveCount(1);
	await does(page, (service) => service.end());
	await say(page, "Second");
	await expect(turns(page)).toHaveCount(2);
	await expect(turns(page).nth(1)).toContainText("You wrote: Second");
});

test("limits that are chosen in a closed session hold for the message that opens it again", async ({
	page,
}) => {
	await open(page);
	await say(page, "First");
	await expect(turns(page)).toHaveCount(1);
	await does(page, (service) => service.end());
	const choose = async (name: RegExp) => {
		await limits(page).click();
		await page.getByRole("menuitemradio", { name }).click();
	};
	await choose(/^Read only/);
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);
	await expect(composer(page)).not.toContainText("Not changed");
	await say(page, "Second");
	await expect(turns(page).nth(1)).toContainText("You wrote: Second");
	expect(
		(await asked(page))
			.filter(({ route }) => /configure|send/.test(route))
			.map(({ route }) => route),
	).toEqual(["sendMessage", "configureSession", "sendMessage"]);
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);

	// Where they cannot be set, nothing goes out, and the button says what the session has.
	await does(page, (service) => {
		service.end();
		service.breaks("configureSession", {
			status: 502,
			code: "adapter_error" as never,
			detail: "The runtime did not answer.",
			record: null,
		});
	});
	await choose(/^Ask first/);
	await say(page, "Third");
	await expect(composer(page)).toContainText(
		"Not sent: Ask first could not be set. The runtime did not answer.",
	);
	await expect(field(page)).toHaveText("Third");
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);
	await expect(turns(page)).toHaveCount(2);
});

test("tighter limits hold from the next turn on, and end what was allowed", async ({
	page,
}) => {
	await open(page);
	await say(page, "Run touch one.txt");
	await card(page)
		.getByRole("button", { name: /session/ })
		.click();
	await expect(turns(page)).toContainText("Done.");
	await limits(page).click();
	await expect(
		page.getByRole("menuitemradio", { name: /^No limits/ }),
	).toContainText("Not yet tested with Codex");
	await page.getByRole("menuitemradio", { name: /^Read only/ }).click();
	await expect(composer(page)).toContainText("ends and does not come back");
	expect((await asked(page)).at(-1)).toEqual({
		route: "configureSession",
		rest: [{ preset: "read-only" }],
	});
	// The button names them at once, though the service tells of them with the next turn.
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);
	await say(page, "Again");
	await expect(turns(page).last()).toContainText("You wrote: Again");
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);
});

test("limits that were chosen before are not asked for again after others were chosen", async ({
	page,
}) => {
	await open(page);
	const choose = async (name: RegExp) => {
		await limits(page).click();
		await page.getByRole("menuitemradio", { name }).click();
	};
	await does(page, (service) => service.breaks("configureSession"));
	await choose(/^Work in this project/);
	await choose(/^Read only/);
	await page.waitForTimeout(1000);
	expect((await asked(page)).map(({ rest }) => rest[0])).toEqual([
		{ preset: "project" },
		{ preset: "read-only" },
	]);
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);
	await expect(composer(page)).not.toContainText("does not know");
	// Where nobody ever answers, it is not said that nothing changed.
	await does(page, (service) => {
		for (let i = 0; i < 3; i++)
			service.breaks("configureSession", undefined, true);
		for (let i = 0; i < 2; i++) service.breaks("readSession");
	});
	await choose(/^Ask first/);
	await expect(composer(page)).toContainText(
		"Studio does not know whether this was changed",
	);
	// Until the service answers, and says what the session runs with.
	await expect(composer(page)).not.toContainText("does not know");
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Ask first/);
	// Alone it is asked for again, and nobody has to hear of it.
	await does(page, (service) => service.breaks("configureSession"));
	await choose(/^Read only/);
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);
	await expect.poll(async () => (await asked(page)).length).toBe(7);
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);
	await expect(composer(page)).not.toContainText("does not know");
});
