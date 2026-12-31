// A letter that somebody types draws no turn of the agent panel again (`OneTurn` in `src/workspace/agent/AgentPanel.tsx`), and yet
// what a turn shows reaches it when it changes.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { composer, field, limits, panel, say, turns } from "./live-panel";
import { comesBack, does, holds, open, row } from "./sessions-page";
import { DEV, type OpenOptions, openShell } from "./shell-page";

test.use({ baseURL: DEV });

/**
 * Counts what React runs under each turn, by the turn's number, and under the message box. Nothing that a person can see tells
 * that, so React is asked as its own developer tools ask it. Nothing of this is in the app.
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
		const draws: Record<string, number> = {};
		const walk = (fiber: Fiber, under?: string) => {
			const host = fiber.tag === 5 ? fiber.memoizedProps : {};
			const at =
				under ??
				(host["data-turn"] !== undefined
					? String(host["data-turn"])
					: host["data-slot"] === "composer"
						? "composer"
						: undefined);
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
/** Those of the turns with these numbers. */
const drawnOf = async (page: Page, ...numbers: number[]) => {
	const all = await drawn(page);
	return numbers.map((n) => all[n] ?? 0);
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

/** A session of the pretended service with four turns that are over, the last of which failed. */
async function fourTurns(page: Page) {
	await open(page);
	await does(page, (service) =>
		service.has("A long one", 60_000, [
			"How many records have a pseudoknot?",
			"Use lab-tool",
			"Is it conserved?",
			"Fail now",
		]),
	);
	await comesBack(page);
	await row(page, /A long one/).click();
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
			expect(Object.keys(all)).toEqual(["composer"]);
		});

	test("and while a turn runs, none but the one whose clock goes on", async ({
		page,
	}) => {
		await fourTurns(page);
		await say(page, "Work");
		const live = turn(page, 5).locator("[data-slot=live-line]");
		await expect(live).toContainText(RUNS);
		// While a turn runs the service is asked now and then whether it is there, and its answer draws every turn.
		await holds(page, "readSession", "session-1");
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

test.describe("and yet what a turn shows reaches it", () => {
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
			await page.route("**/workspace/dev/agentStandIn.tsx*", async (route) => {
				const response = await route.fetch();
				const body = await response.text();
				const changed = body
					.replace(/^(\s*)peekOf,$/m, "$1peekOf: window.cards ?? peekOf,")
					.replace(/^(\s*)opens: OPENS,$/m, "$1opens: window.ways ?? OPENS,");
				expect(changed.match(/window\.(cards|ways)/g)).toHaveLength(2);
				await route.fulfill({ response, body: changed });
			});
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
