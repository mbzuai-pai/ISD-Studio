// Neither a letter that somebody types nor an event of the turn that runs draws a turn of the agent panel again that shows the same
// (`OneTurn` in `src/workspace/agent/AgentPanel.tsx`), and yet what a turn shows reaches it when it changes. Nor do they draw the
// window round the panel: whoever makes the shell does not read the session (`useShownSession`).
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	card,
	composer,
	field,
	hears,
	limits,
	panel,
	say,
	turns,
} from "./live-panel";
import { comesBack, does, holds, open, row, stop } from "./sessions-page";
import { DEV, type OpenOptions, openShell, routeModule } from "./shell-page";

test.use({ baseURL: DEV });

/**
 * Counts what React runs under each turn, by the turn's number, under the message box, and under the regions of the window round
 * the panel, by their names. Nothing that a person can see tells that, so React is asked as its own developer tools ask it.
 * Nothing of this is in the app.
 */
const countsDraws = (page: Page) =>
	page.addInitScript(() => {
		type Fiber = {
			tag: number;
			flags: number;
			memoizedProps: Record<string, unknown>;
			child: Fiber | null;
			sibling: Fiber | null;
			alternate: Fiber | null;
		};
		/** A function component, with `memo` or `forwardRef` around it or not. */
		const FUNCTIONS = [0, 11, 14, 15];
		const REGIONS = ["titlerow", "sidebar", "canvas"];
		const draws: Record<string, number> = {};
		const walk = (fiber: Fiber, under?: string) => {
			const host = fiber.tag === 5 ? fiber.memoizedProps : {};
			// The strip stands within the canvas's region, and is counted by itself.
			const at =
				host["data-region"] === "strip"
					? "strip"
					: (under ??
						(host["data-turn"] !== undefined
							? String(host["data-turn"])
							: host["data-slot"] === "composer"
								? "composer"
								: REGIONS.find((region) => region === host["data-region"])));
			// The lowest flag says that React ran it this time.
			const ran = !fiber.alternate || fiber.flags & 1;
			if (at !== undefined && ran && FUNCTIONS.includes(fiber.tag))
				draws[at] = (draws[at] ?? 0) + 1;
			// Where React did not go into a part of the tree, its flags are those of an earlier time.
			if (fiber.alternate && fiber.child === fiber.alternate.child) return;
			for (let one = fiber.child; one; one = one.sibling) walk(one, at);
		};
		Object.assign(window, {
			draws,
			__REACT_DEVTOOLS_GLOBAL_HOOK__: {
				supportsFiber: true,
				inject: () => 1,
				onCommitFiberRoot: (_: number, root: { current: Fiber }) =>
					walk(root.current),
				onCommitFiberUnmount: () => {},
				onPostCommitFiberRoot: () => {},
				checkDCE: () => {},
			},
		});
	});
type Counted = { draws: Record<string, number> };
const forget = (page: Page) =>
	page.evaluate(() => {
		const { draws } = window as unknown as Counted;
		for (const key of Object.keys(draws)) delete draws[key];
	});
const drawn = (page: Page) =>
	page.evaluate(() => ({ ...(window as unknown as Counted).draws }));
/** Those of the turns with these numbers, or of the regions with these names. */
const drawnOf = async (page: Page, ...of: (number | string)[]) => {
	const all = await drawn(page);
	return of.map((one) => all[one] ?? 0);
};

/** The clock of a turn that runs, however long it has run. */
const RUNS = /Running: sleep 60· \d+:\d\d/;
/** The seconds that it shows. */
const seconds = async (line: Locator) => {
	const [, minutes, of] =
		/· (\d+):(\d\d)/.exec((await line.textContent()) ?? "") ?? [];
	return Number(minutes) * 60 + Number(of);
};

const turn = (page: Page, n: number) => page.locator(`[data-turn="${n}"]`);
const summary = (page: Page, n: number) =>
	turn(page, n).locator("[data-slot=turn-summary]");
const record = (page: Page, n: number) =>
	turn(page, n).locator("[data-slot=answer-record]");

const old = (page: Page, options: Partial<OpenOptions> = {}) =>
	openShell(page, { width: 1280, height: 800, ...options });
/** The answers of a request count from a second after they came into view. */
const answer = async (page: Page, name: string) => {
	const button = panel(page).getByRole("button", { name, exact: true });
	await expect(button).not.toHaveAttribute("aria-disabled");
	await button.click();
};

/** A session of the pretended service in which these were sent. */
async function sent(page: Page, ...messages: string[]) {
	await open(page);
	await page.evaluate(async (messages) => {
		await window.shellDev?.sessions.has("A long one", 60_000, messages);
	}, messages);
	await comesBack(page);
	await row(page, /A long one/).click();
	// It has been read: until then nothing that is written is taken, and Enter can come before that.
	await expect(turn(page, messages.length)).toBeVisible();
}

/** Four turns that are over, the last of which failed. */
async function fourTurns(page: Page) {
	await sent(
		page,
		"How many records have a pseudoknot?",
		"Use lab-tool",
		"Is it conserved?",
		"Fail now",
	);
	await expect(summary(page, 4)).toContainText("Failed");
}

/** Types letter by letter, as a person does, and tells what React ran meanwhile. */
async function typed(page: Page, words = "Compare them") {
	await forget(page);
	await field(page).pressSequentially(words);
	await expect(field(page)).toHaveValue(new RegExp(words));
	return drawn(page);
}

test.describe("no letter draws a turn again", () => {
	test.beforeEach(({ page }) => countsDraws(page));

	test("in a session of the pretended service", async ({ page }) => {
		await fourTurns(page);
		// What is counted is what happens: each turn was drawn when it came.
		for (const n of await drawnOf(page, 1, 2, 3, 4))
			expect(n).toBeGreaterThan(0);
		await field(page).click();
		const all = await typed(page);
		expect(all.composer).toBeGreaterThan(0);
		expect(Object.keys(all)).toEqual(["composer"]);
	});

	for (const [what, options] of [
		["a turn with a request, a file and references", { agent: "finished" }],
		[
			"a turn with words from the record under it",
			{ agent: "failed", became: "unchecked" },
		],
	] as const)
		test(`on the page of one stand-in session, with ${what}`, async ({
			page,
		}) => {
			await old(page, options);
			await expect(summary(page, 2)).toBeVisible();
			await field(page).click();
			const all = await typed(page);
			expect(all.composer).toBeGreaterThan(0);
			// This page keeps its one session itself, and is drawn all over. Of the turns, which go by numbers, none is.
			expect(Object.keys(all).filter(Number)).toEqual([]);
		});

	test("and while a turn runs, none but the one whose clock goes on", async ({
		page,
	}) => {
		await fourTurns(page);
		await say(page, "Work");
		const live = turn(page, 5).locator("[data-slot=live-line]");
		await expect(live).toContainText(RUNS);
		const all = await typed(page);
		expect(await drawnOf(page, 1, 2, 3, 4)).toEqual([0, 0, 0, 0]);
		expect(all.composer).toBeGreaterThan(0);
		// The clock is the turn's own, and goes on in one that is not drawn again.
		const then = await seconds(live);
		await expect.poll(() => seconds(live)).toBeGreaterThan(then);
		// What becomes of it is still told there.
		await does(page, (service) => service.of("session-1").finish());
		await expect(summary(page, 5)).toContainText("Done");
	});
});

test.describe("nor does either draw the window round the panel", () => {
	test.beforeEach(({ page }) => countsDraws(page));
	/** The explorer and the list of sessions are in the sidebar, and the inspector is in the canvas. */
	const ROUND = ["titlerow", "sidebar", "canvas"];
	const NONE = ROUND.map(() => 0);

	test("with several sessions", async ({ page }) => {
		await fourTurns(page);
		// What is counted is what happens: each was drawn when the page came.
		for (const times of await drawnOf(page, ...ROUND))
			expect(times).toBeGreaterThan(0);
		await field(page).click();
		expect((await typed(page)).composer).toBeGreaterThan(0);
		expect(await drawnOf(page, ...ROUND)).toEqual(NONE);

		await say(page, "Work");
		await expect(turn(page, 5).locator("[data-slot=live-line]")).toContainText(
			RUNS,
		);
		await forget(page);
		await does(page, (service) =>
			service
				.of("session-1")
				.emits(
					"message.delta",
					{ text: "Here it is." },
					{ turn: "turn-5", item: "words" },
				),
		);
		await expect(turn(page, 5)).toContainText("Here it is.");
		expect((await drawn(page))[5]).toBeGreaterThan(0);
		expect(await drawnOf(page, ...ROUND)).toEqual(NONE);
	});

	test("nor where the message is written in the strip under the canvas", async ({
		page,
	}) => {
		await openShell(page, {
			width: 820,
			height: 700,
			service: "sessions",
			has: 1,
		});
		const strip = page.locator("[data-slot=composer-one-row]");
		const box = strip.getByRole("textbox");
		await box.fill("Work");
		await box.press("Enter");
		await expect(strip.locator("[data-slot=live-line]")).toContainText(
			"Running: sleep 60",
		);
		await forget(page);
		await box.pressSequentially("Compare them");
		await expect(box).toHaveValue("Compare them");
		expect((await drawn(page)).strip).toBeGreaterThan(0);
		expect(await drawnOf(page, ...ROUND)).toEqual(NONE);

		await forget(page);
		await does(page, (service) =>
			service
				.of("session-2")
				.emits(
					"tool.started",
					{ tool: "lab-tool", server: "lab" },
					{ turn: "turn-1", item: "tool" },
				),
		);
		await expect(strip.locator("[data-slot=live-line]")).toContainText(
			"lab-tool",
		);
		expect((await drawn(page)).strip).toBeGreaterThan(0);
		expect(await drawnOf(page, ...ROUND)).toEqual(NONE);

		// Another session comes into the strip. It takes a moment to be drawn, and the box is not made anew meanwhile.
		const was = await box.elementHandle();
		await page.keyboard.press("ControlOrMeta+k");
		await page.keyboard.type("New session");
		await page.keyboard.press("Enter");
		await expect(page.locator("[data-region=strip] textarea")).toHaveAttribute(
			"aria-label",
			"Message to Agent 3",
		);
		expect(await was?.evaluate((el) => el.isConnected)).toBe(true);
	});
});

test.describe("nor does an event of the turn that runs", () => {
	test.beforeEach(({ page }) => countsDraws(page));

	/** The fifth turn runs a command. Under the fourth are words from the record, which are made anew with each event too. */
	async function fifthRuns(page: Page) {
		await fourTurns(page);
		await does(page, (service) =>
			service.of("session-1").findsUnchecked("Is it conserved?"),
		);
		await expect(
			turn(page, 4).getByRole("button", { name: "Put in the message box" }),
		).toBeVisible();
		await say(page, "Work");
		await expect(turn(page, 5).locator("[data-slot=live-line]")).toContainText(
			RUNS,
		);
		await forget(page);
	}
	/** Of what was drawn since the last time, something is under the turn that runs and nothing under one that is over. */
	async function onlyTheFifth(page: Page) {
		expect(await drawnOf(page, 1, 2, 3, 4)).toEqual([0, 0, 0, 0]);
		expect((await drawn(page))[5]).toBeGreaterThan(0);
		await forget(page);
	}

	test("its words, a tool, a request and the answer to it, and its end", async ({
		page,
	}) => {
		await fifthRuns(page);
		const live = turn(page, 5).locator("[data-slot=live-line]");
		await does(page, (service) => {
			for (const text of ["One ", "piece ", "more"])
				service
					.of("session-1")
					.emits("message.delta", { text }, { turn: "turn-5", item: "words" });
		});
		await expect(turn(page, 5)).toContainText("One piece more");
		await onlyTheFifth(page);

		await does(page, (service) =>
			service
				.of("session-1")
				.emits(
					"tool.started",
					{ tool: "lab-tool", server: "lab" },
					{ turn: "turn-5", item: "tool" },
				),
		);
		await expect(live).toContainText("lab-tool");
		await onlyTheFifth(page);
		await does(page, (service) =>
			service
				.of("session-1")
				.emits(
					"tool.ended",
					{ tool: "lab-tool", server: "lab", status: "completed" },
					{ turn: "turn-5", item: "tool" },
				),
		);
		await expect(live).not.toContainText("lab-tool");
		await onlyTheFifth(page);

		await does(page, (service) => service.of("session-1").asks("which one"));
		await expect(card(page)).toContainText("Which one?");
		await onlyTheFifth(page);
		await does(page, (service) => {
			void service
				.of("session-1")
				.routes.replyToRequest("session-1", "approval-1", {
					option: "allow-once",
				});
		});
		await expect(summary(page, 5)).toContainText("Done");
		await onlyTheFifth(page);
	});

	test("nor the look that is taken now and then at whether the service is there", async ({
		page,
	}) => {
		await page.clock.install();
		await fifthRuns(page);
		const look = await holds(page, "readSession", "session-1");
		await page.clock.fastForward(10_000);
		await look.isAsked();
		await forget(page);
		await look.goesOn();
		// What it answers is taken in: the message box is drawn with it.
		await expect
			.poll(async () => (await drawn(page)).composer ?? 0)
			.toBeGreaterThan(0);
		expect(await drawnOf(page, 1, 2, 3, 4)).toEqual([0, 0, 0, 0]);
	});
});

test.describe("and yet what a turn shows reaches it", () => {
	test("a reason for a denial that went to nobody, at a turn that is over", async ({
		page,
	}) => {
		// Studio's own request holds nobody up: its turn ends and another follows while it waits.
		await sent(page, "Own a.txt");
		await does(page, (service) => service.of("session-1").finish());
		await say(page, "Hello");
		await expect(summary(page, 2)).toContainText("Done");
		await answer(page, "Deny…");
		await page.getByRole("textbox", { name: /why/i }).fill("Keep it");
		// Something is in the message box, so the reason cannot go back there.
		await field(page).fill("a draft");
		// Another window allows it.
		await does(page, (service) => {
			void service
				.of("session-1")
				.routes.replyToRequest("session-1", "approval-1", {
					option: "allow-once",
				});
		});
		const allowed = record(page, 1);
		await expect(allowed).toContainText("You allowed this once");
		await allowed.getByRole("button").first().click();
		await expect(allowed).toContainText(/Your reason, not sent\s*Keep it/);
	});

	test("the end of a command that is told late", async ({ page }) => {
		await sent(page, "Hello");
		await page.evaluate(() => {
			const service = window.shellDev?.sessions.of("session-1");
			if (service) service.losesCommands = true;
		});
		await say(page, "Work");
		await expect(turn(page, 2).locator("[data-slot=live-line]")).toContainText(
			RUNS,
		);
		await stop(page).click();
		await expect(summary(page, 2)).toContainText("Stopped by you");
		await say(page, "Again");
		await expect(summary(page, 3)).toContainText("Done");
		await expect(turn(page, 2)).toContainText("1 command may still be running");
		await does(page, (service) =>
			service
				.of("session-1")
				.emits(
					"command.ended",
					{ status: "completed", exit_code: 0 } as never,
					{ turn: "turn-2", item: "item-2" },
				),
		);
		await expect(turn(page, 2)).toContainText("Ran 1 command");
		await expect(turn(page, 2)).not.toContainText("may still be running");
	});

	test("a message that joins the turn before", async ({ page }) => {
		await sent(page, "Hello", "And then?");
		await expect(summary(page, 2)).toContainText("Done");
		await expect(turn(page, 1)).not.toContainText("Count them too");
		await does(page, (service) =>
			service
				.of("session-1")
				.emits(
					"input.sent",
					{ message_id: "late", text: "Count them too", how: "steer" },
					{ turn: "turn-1" },
				),
		);
		await expect(turn(page, 1)).toContainText("Count them too");
	});

	test("what an earlier turn has told in full, when that changes", async ({
		page,
	}) => {
		await sent(page, "Hello", "Use lab-tool");
		const full = /Studio cannot tell what that tool changed or sent\./;
		const inFull = (n: number) => summary(page, n).getByText(full);
		await expect(inFull(2)).toBeVisible();
		// The first turn turns out to have used the same tool: the second says it only where it is asked, from then on.
		await does(page, (service) => {
			const its = { tool: "lab-tool", server: "lab" };
			const of = { turn: "turn-1", item: "late" };
			service.of("session-1").emits("tool.started", its, of);
			service
				.of("session-1")
				.emits("tool.ended", { ...its, status: "completed" }, of);
		});
		await expect(inFull(1)).toBeVisible();
		await expect(inFull(2)).toBeHidden();
	});

	test("the summary of a turn that ends, its answer to take along, and Retry where it failed", async ({
		page,
	}) => {
		await sent(page, "Hello");
		const offered = async (n: number) => {
			await summary(page, n).getByRole("button", { name: "Turn menu" }).click();
			await expect(
				page.getByRole("menuitem", { name: "Copy the answer" }),
			).toBeVisible();
			await expect(
				page.getByRole("menuitem", { name: "Copy the summary" }),
			).toBeVisible();
			await page.keyboard.press("Escape");
		};
		/** Turn `n` runs a command and has said something. */
		const says = async (n: number) => {
			await say(page, "Work");
			await expect(
				turn(page, n).locator("[data-slot=live-line]"),
			).toContainText(RUNS);
			await page.evaluate((n) => {
				window.shellDev?.sessions
					.of("session-1")
					.emits(
						"message.delta",
						{ text: "Here it is." },
						{ turn: `turn-${n}`, item: `words-${n}` },
					);
			}, n);
			await expect(turn(page, n)).toContainText("Here it is.");
			await expect(summary(page, n)).toHaveCount(0);
		};

		await says(2);
		await does(page, (service) => service.of("session-1").finish());
		await expect(summary(page, 2)).toContainText("Done");
		await offered(2);

		await says(3);
		const retry = turn(page, 3).getByRole("button", { name: "Retry" });
		await expect(retry).toHaveCount(0);
		await does(page, (service) =>
			service.of("session-1").emits(
				"turn.ended",
				{
					status: "failed",
					error: "The model is overloaded.",
					forced_shutdown: false,
				},
				{ turn: "turn-3" },
			),
		);
		await expect(summary(page, 3)).toContainText("Failed");
		await expect(summary(page, 3)).toContainText("The model is overloaded.");
		await expect(retry).toBeVisible();
		await offered(3);
	});

	test("that nothing is told of the session any more, where its clock stops", async ({
		page,
	}) => {
		await fourTurns(page);
		await say(page, "Work");
		const live = turn(page, 5).locator("[data-slot=live-line]");
		await expect(live).toContainText(RUNS);
		await field(page).pressSequentially("and then");
		// And nobody is there when the shell tries again, however late the test looks.
		await does(page, (service) => {
			service.of("session-1").disconnect();
			service.of("session-1").isThere(false);
		});
		await expect(live).toHaveText("Last known: Running: sleep 60");
	});

	test("the session's name, which gets a number when there is a second one", async ({
		page,
	}) => {
		await fourTurns(page);
		const name = turn(page, 1).locator("[data-slot=agent-turn] h3");
		await expect(name).toHaveText("Agent · turn 1");
		// Nothing more is read of the session meanwhile: its turns stay as they are.
		await holds(page, "readSession", "session-1");
		await does(page, (service) => service.has("Another", 1000, ["Hello"]));
		await comesBack(page);
		await expect(name).toHaveText("Agent 1 · turn 1");
	});

	test("the limits that the session has now, at what ran without a question", async ({
		page,
	}) => {
		await old(page, { agent: "finished" });
		const first = turn(page, 1);
		await first.locator("[data-slot=activity-group] > button").click();
		const rows = first.locator("[data-slot=activity-row]");
		await expect(rows).not.toContainText("Not asked");
		await limits(page).click();
		await page.getByRole("menuitemradio", { name: /^Ask first/ }).click();
		await expect(rows).toContainText(
			"Not asked: within the limits this session had then (Work in this project)",
		);
	});

	test("what became of an approval: that the next turn's limits end it, and that it is revoked", async ({
		page,
	}) => {
		await old(page);
		await answer(page, "Allow for this session");
		// The next request waits: nothing of the turns changes until it is answered.
		await expect(panel(page).locator("[data-slot=request-card]")).toContainText(
			"embed",
		);
		const approved = record(page, 2).first();
		await approved.getByRole("button").first().click();
		await expect(approved).toContainText("until you close the session");
		// Tighter limits, for the turn after this one: all that changes is what the approval covers.
		await limits(page).click();
		await page.getByRole("menuitemradio", { name: /^Ask first/ }).click();
		await expect(approved).not.toContainText("until you close the session");
		await limits(page).click();
		await page
			.getByRole("menuitemradio", { name: /^Work in this project/ })
			.click();
		await expect(approved).toContainText("until you close the session");

		await answer(page, "Allow once");
		await page.evaluate(() => window.shellDev?.end("failed"));
		await expect(summary(page, 2)).toContainText("Failed");
		await say(page, "And the loops?");
		await expect(turns(page)).toHaveCount(3);
		await limits(page).click();
		await page.getByRole("menuitem", { name: "Permissions…" }).click();
		await page
			.locator("[data-slot=permission-popover]")
			.getByRole("button", { name: /^Revoke/ })
			.click();
		await expect(approved).toContainText("no longer in force");
		await expect(approved).toContainText("Was allowed");
	});

	test("that a turn is not the last one any more, where it could be tried again", async ({
		page,
	}) => {
		await old(page, { agent: "failed" });
		const retry = turn(page, 2).getByRole("button", { name: "Retry" });
		await expect(retry).toBeVisible();
		await say(page, "Something else");
		await expect(turns(page)).toHaveCount(3);
		await expect(retry).toHaveCount(0);
	});

	test("that words from the record wait to be sent, where they could be put back", async ({
		page,
	}) => {
		// The turn runs, and nothing of it changes.
		await old(page, { agent: "working", became: "unchecked" });
		const putBack = turn(page, 2).getByRole("button", {
			name: "Put in the message box",
		});
		await putBack.click();
		await expect(field(page)).toHaveValue(/write the counts/);
		// A turn that runs takes nothing: the words are held.
		await field(page).press("Enter");
		await expect(
			panel(page).locator("[data-slot=person-message][data-state=held]"),
		).toBeVisible();
		await expect(putBack).toHaveCount(0);
		// The turn fails, and they are in the box again: sent from there, the record says so.
		await page.evaluate(() => window.shellDev?.end("failed"));
		await expect(field(page)).toHaveValue(/write the counts/);
		await field(page).press("Enter");
		await expect(turn(page, 2)).toContainText(
			"You have sent these words since.",
		);
	});

	test("Retry of a turn that was drawn before a draft was written and another model was chosen", async ({
		page,
	}) => {
		await fourTurns(page);
		await field(page).pressSequentially("Something for later");
		await composer(page)
			.getByRole("button", { name: /^Model: / })
			.click();
		await page.getByRole("menuitemradio", { name: "Large" }).click();
		await expect(
			composer(page).getByRole("button", { name: /^Model: Large/ }),
		).toBeVisible();
		await turn(page, 4).getByRole("button", { name: "Retry" }).click();
		await expect(turns(page)).toHaveCount(5);
		await expect(turn(page, 5)).toContainText("Fail now");
		const ran = await page.evaluate(() =>
			window.shellDev?.sessions
				.of("session-1")
				.events.flatMap((event) =>
					event.kind === "turn.started" ? [event.data.model] : [],
				),
		);
		expect(ran?.at(-1)).toBe("large");
		await expect(field(page)).toHaveValue("Something for later");
	});

	test.describe("with a stand-in that the test can change", () => {
		// The stand-in's cards and its ways out are the same from the start to the end: here they are what the test says.
		test.beforeEach(async ({ page }) => {
			await routeModule(
				page,
				"workspace/dev/agentStandIn.tsx",
				async (route) => {
					const response = await route.fetch();
					const body = await response.text();
					const changed = body
						.replace(/^(\s*)peekOf,$/m, "$1peekOf: window.cards ?? peekOf,")
						.replace(/^(\s*)opens: OPENS,$/m, "$1opens: window.ways ?? OPENS,");
					expect(changed.match(/window\.(cards|ways)/g)).toHaveLength(2);
					await route.fulfill({ response, body: changed });
				},
			);
			await old(page, { agent: "finished" });
		});

		test("the card of what is referred to in a turn", async ({ page }) => {
			const chip = turn(page, 2)
				.locator("[data-slot=person-message] [data-slot=ref-chip-main]")
				.first();
			const card = page.locator("[data-slot=peek-card]");
			await chip.hover();
			await expect(card).toContainText("GCGAU · AUCGC");
			await page.mouse.move(0, 0);
			await expect(card).toHaveCount(0);
			await page.evaluate(() => {
				Object.assign(window, {
					cards: () => ({ kind: "region", name: "Another card" }),
				});
			});
			// A letter has the panel read the session again.
			await field(page).pressSequentially("a");
			await chip.hover();
			await expect(card).toContainText("Another card");
		});

		test("what leads out of the panel, which a turn offers where it is there, and goes to as it is by now", async ({
			page,
		}) => {
			const review = summary(page, 2).getByRole("button", { name: "Review" });
			const undo = summary(page, 2).getByRole("button", { name: "Undo…" });
			const menu = summary(page, 2).getByRole("button", { name: "Turn menu" });
			const items = page.getByRole("menuitem");
			const history = items.filter({ hasText: "Show in History" });
			await expect(review).toBeVisible();
			await expect(undo).toBeVisible();

			/** These are the ways out from here on; a letter has the panel read the session again. */
			const leads = async (...where: string[]) => {
				await page.evaluate((where) => {
					const own = window as unknown as { went?: string[]; ways?: unknown };
					own.went ??= [];
					own.ways = Object.fromEntries(
						where.map((one) => [one, () => own.went?.push(one)]),
					);
				}, where);
				await field(page).pressSequentially("a");
			};
			// Others in the same places: the turn need not be drawn again, and a press goes to the new ones.
			await leads("review", "undo", "history");
			await review.click();
			await undo.click();
			await menu.click();
			await history.click();
			expect(
				await page.evaluate(
					() => (window as unknown as { went: string[] }).went,
				),
			).toEqual(["review", "undo", "history"]);

			// One goes at a time.
			await leads("review", "undo");
			await menu.click();
			await expect(items.first()).toBeVisible();
			await expect(history).toHaveCount(0);
			await page.keyboard.press("Escape");
			await leads("review");
			await expect(undo).toHaveCount(0);
			await expect(review).toBeVisible();
			await leads();
			await expect(review).toHaveCount(0);
			await menu.click();
			await expect(items.first()).toBeVisible();
			await expect(items.filter({ hasText: /Review|Undo/ })).toHaveCount(0);
		});
	});
});

test.describe("a menu whose button goes with the turns closes", () => {
	const menu = (page: Page) => page.getByRole("menu");
	/** A turn that asked to run a command is over, and the next one asks this. */
	const asks = async (page: Page, text: string) => {
		await open(page);
		await say(page, "Run touch a.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (sessions) => {
			void sessions
				.of("session-1")
				.routes.replyToRequest("session-1", "approval-1", {
					option: "allow-once",
				});
		});
		await expect(turn(page, 1).locator("[data-slot=turn-summary]")).toHaveCount(
			1,
			{ timeout: 15_000 },
		);
		await say(page, text);
		await expect(card(page)).toBeVisible();
	};
	const opens = async (page: Page) => {
		await page.getByRole("button", { name: "Turn menu" }).first().click();
		await expect(menu(page)).toBeVisible();
	};

	test("where another request takes the place of the one before, for which nobody draws the window", async ({
		page,
	}) => {
		await countsDraws(page);
		await asks(page, "Ask which");
		const spoken = await hears(page);
		// A command waits behind the question, and its card is higher.
		await does(page, (sessions) => {
			const session = sessions.of("session-1");
			const [command, question] = session.events.filter(
				({ kind }) => kind === "approval.requested",
			);
			const turn = question?.turn_id ?? "";
			session.emits(
				"approval.requested",
				{
					...command?.data,
					approval_id: "approval-9",
					turn_id: turn,
				} as never,
				{ turn, item: "item-99" },
			);
		});
		await expect.poll(async () => (await spoken()).join()).toContain("touch");
		await page.setViewportSize({ width: 1280, height: 400 });
		await opens(page);
		await forget(page);
		await does(page, (sessions) => {
			const session = sessions.of("session-1");
			const [, question] = session.events.filter(
				({ kind }) => kind === "approval.requested",
			);
			session.emits(
				"approval.answered",
				{ ...question?.data, option: "allow-once", source: "person" } as never,
				{ turn: question?.turn_id ?? "", item: question?.item_id ?? "" },
			);
		});
		await expect(page.locator("[role=log]")).toBeHidden();
		await expect(menu(page)).toHaveCount(0);
		await expect(panel(page)).toBeFocused();
		expect(await drawnOf(page, "titlerow", "sidebar", "canvas")).toEqual([
			0, 0, 0,
		]);
	});

	test("where the window gets lower", async ({ page }) => {
		await asks(page, "Run touch b.txt");
		await opens(page);
		await page.setViewportSize({ width: 1280, height: 400 });
		await expect(page.locator("[role=log]")).toBeHidden();
		await expect(menu(page)).toHaveCount(0);
	});
});
