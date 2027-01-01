// What goes wrong between the window and the service (`src/workspace/agent/useLiveSession.ts`): answers that are lost, events that
// come long after them, and a service that has gone. Whoever sits there loses no word, sends nothing twice, and reads what is so.
import { expect, type Page, test } from "@playwright/test";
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

test.use({ baseURL: DEV });

const REFUSED =
	"Your answer did not reach the agent: The runtime did not take it.";
const got = (page: Page) =>
	page.evaluate(() => window.shellDev?.service.got ?? []);
/** Where focus is: the part of the panel, and never the panel as a whole. */
const focusIn = (page: Page) =>
	page.evaluate(() => {
		const at = document.activeElement;
		return (
			at?.closest(
				"[data-slot=request-card], [data-slot=agent-turn], [data-slot=composer]",
			) ?? at
		)?.getAttribute("data-slot");
	});

test.describe("an answer that the runtime does not take, where that is told late,", () => {
	const late = async (page: Page, act: () => Promise<void>) => {
		await does(page, (service) => {
			service.tells(false);
			service.takesNoAnswer();
		});
		await act();
		// The service has refused it by now, and the window has not been told what came of it.
		await page.waitForTimeout(600);
		await does(page, (service) => service.tells(true));
	};

	test("leaves the request there, to be answered again", async ({ page }) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		const heard = await hears(page);
		await late(page, () => answer(page, "Allow once"));
		await expect(card(page)).toContainText(REFUSED);
		expect((await heard()).join()).not.toContain("asks to run");
		await answer(page, "Allow once");
		await expect(turns(page)).toContainText("Done.");
	});

	test("says nothing of the answer that the person has given since", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (service) => {
			service.takesNoAnswer();
			const { replyToRequest } = service.routes;
			let nth = 0;
			// The first refusal comes long after the event that tells of it, and the reply to the second one takes longer still.
			Object.assign(service.routes, {
				replyToRequest: async (...asked: Parameters<typeof replyToRequest>) => {
					const wait = nth++ === 0 ? 2200 : 3500;
					if (wait === 3500) await new Promise((go) => setTimeout(go, wait));
					return replyToRequest(...asked).finally(
						() => new Promise((go) => setTimeout(go, wait)),
					);
				},
			});
		});
		const heard = await hears(page);
		await answer(page, "Allow once");
		await expect(card(page)).toHaveCount(0);
		await expect(card(page)).toBeVisible();
		await answer(page, "Allow once");
		await expect(card(page)).toContainText("Your answer is on its way.");
		await page.waitForTimeout(1500);
		await expect(card(page)).toContainText("Your answer is on its way.");
		await expect(turns(page)).toContainText("Done.", { timeout: 6000 });
		expect((await heard()).join()).not.toContain("did not reach");
	});

	test("keeps the reason for a denial", async ({ page }) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await answer(page, "Deny…");
		const why = page.getByRole("textbox", { name: /reason|why/i });
		await why.fill("Keep it");
		await late(page, () => answer(page, /^Deny$/));
		await expect(card(page)).toContainText(REFUSED);
		if ((await why.count()) === 0) await answer(page, "Deny…");
		await expect(why).toHaveValue("Keep it");
		await answer(page, /^Deny$/);
		await expect(turns(page)).toContainText("Your reason: Keep it");
		await expect(field(page)).toHaveText("");
	});

	test("stops nothing", async ({ page }) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await late(page, () => answer(page, "Deny and stop"));
		await expect(card(page)).toContainText(REFUSED);
		await expect(panel(page)).not.toContainText("Stopping");
		await panel(page)
			.getByRole("button", { name: "Stop", exact: true })
			.click();
		await expect(turns(page)).toContainText("Stopped by you");
	});

	test("gives a message back that was the answer to a question", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Whisper which colour");
		await expect(card(page)).toContainText("Which colour?");
		await page.waitForTimeout(1100);
		const heard = await hears(page);
		await late(page, () => say(page, "Blue"));
		await expect(card(page)).toContainText("Which colour?");
		await expect(field(page)).toHaveText("Blue");
		const line = "Not sent: your answer did not end the turn";
		await expect(composer(page)).toContainText(line);
		expect((await heard()).filter((words) => words === line)).toHaveLength(1);
		expect(await got(page)).toEqual(["Whisper which colour"]);
	});
});

test("a message whose answer did end the turn says so, once that is known", async ({
	page,
}) => {
	await open(page);
	await say(page, "Whisper which colour");
	await expect(card(page)).toContainText("Which colour?");
	await page.waitForTimeout(1100);
	await does(page, (service) => {
		service.tells(false);
		for (let i = 0; i < 3; i++)
			service.breaks("replyToRequest", undefined, true);
	});
	await say(page, "Blue");
	await expect(composer(page)).toContainText(
		"Not sent: Studio does not know whether your answer ended the turn",
		{ timeout: 6000 },
	);
	const heard = await hears(page);
	await does(page, (service) => service.tells(true));
	const line = "Not sent yet. The turn has ended: you can send it now";
	await expect(composer(page)).toContainText(line);
	await expect(composer(page)).not.toContainText("does not know");
	expect((await heard()).filter((words) => words === line)).toHaveLength(1);
	await expect(field(page)).toHaveText("Blue");
	// Until it is sent the turn has no answer.
	const first = turns(page).first();
	await expect(first).toContainText("Stopped by you");
	await field(page).press("Enter");
	await expect(turns(page).last()).toContainText("You wrote: Blue");
	await expect(first).toContainText("You answered with your next message");
	await expect(first).toContainText("Ended with your answer");
});

test("nor is a message the answer where the person has ended the turn without one meanwhile", async ({
	page,
}) => {
	await open(page);
	await say(page, "Whisper which colour");
	await expect(card(page)).toContainText("Which colour?");
	await page.waitForTimeout(1100);
	await does(page, (service) => {
		for (let i = 0; i < 3; i++) service.breaks("replyToRequest");
	});
	await say(page, "Blue");
	await expect(composer(page)).toContainText(
		"Not sent: Studio does not know whether your answer ended the turn",
		{ timeout: 6000 },
	);
	await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
	const first = turns(page).first();
	await expect(first).toContainText("Stopped by you");
	await say(page, "Fold it");
	await expect(turns(page)).toHaveCount(2);
	await page.waitForTimeout(200);
	await expect(first).toContainText("Stopped by you");
	await expect(first).not.toContainText("You answered");
});

test.describe("an answer that fails", () => {
	test("takes the card from nobody who works on the next request", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Both touch a and touch b");
		await expect(card(page)).toContainText("touch a");
		await does(page, (service) => service.takesNoAnswer(2500));
		await answer(page, "Allow once");
		await expect(card(page)).toContainText("touch b");
		await answer(page, "Deny…");
		const why = page.getByRole("textbox", { name: /reason|why/i });
		await why.pressSequentially("Keep");
		await expect(composer(page)).toContainText("The runtime did not take it.");
		await page.keyboard.type(" it");
		await expect(why).toHaveValue("Keep it");
		await expect(card(page)).toContainText("touch b");
		// By the keyboard Show leads to the card, and a second Enter presses nothing there.
		await composer(page).getByRole("button", { name: "Show" }).focus();
		await page.keyboard.press("Enter");
		await expect(card(page)).toContainText("touch a");
		expect(await focusIn(page)).toBe("request-card");
	});

	test("leads there once: whoever is on an answer after that stays on it", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Both touch a and touch b");
		const once = card(page).getByRole("button", { name: "Allow once" });
		await expect(once).not.toHaveAttribute("aria-disabled");
		await does(page, (service) => service.takesNoAnswer(600));
		await once.focus();
		await page.keyboard.press("Enter");
		await expect(card(page)).toContainText("touch b");
		expect(await focusIn(page)).toBe("request-card");
		const show = composer(page).getByRole("button", { name: "Show" });
		await show.focus();
		await page.keyboard.press("Enter");
		await expect(card(page)).toContainText("touch a");
		await once.focus();
		await does(page, (service) => {
			void service.routes.replyToRequest("session-1", "approval-2", {
				option: "allow-once",
			});
		});
		await expect(card(page)).not.toContainText("of 2");
		await expect(once).toBeFocused();
	});

	test("leads whoever goes by the keyboard back to its card", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		const once = card(page).getByRole("button", { name: "Allow once" });
		await expect(once).not.toHaveAttribute("aria-disabled");
		await does(page, (service) => service.takesNoAnswer(600));
		const heard = await hears(page);
		await once.focus();
		await page.keyboard.press("Enter");
		await expect(card(page)).toHaveCount(0);
		await expect(card(page)).toContainText(REFUSED);
		expect(await focusIn(page)).toBe("request-card");
		await page.waitForTimeout(1500);
		await expect(card(page)).toContainText(REFUSED);
		// It is no new request.
		const all = (await heard()).join();
		expect(all).toContain("did not reach the agent");
		expect(all).not.toContain("asks to run");
		// They are at its card, and need not be told which answer it was.
		expect(all).not.toContain("gave before");
	});
});

test.describe("an Enter that is pressed twice, or held,", () => {
	/** Two of them so far apart, by the clock of the page; how far it was in the end. */
	const twice = async (page: Page, pause: number) => {
		const times = await page.evaluateHandle(() => {
			const all: number[] = [];
			document.addEventListener(
				"keydown",
				({ timeStamp }) => void all.push(timeStamp),
				true,
			);
			return all;
		});
		await page.keyboard.press("Enter");
		await page.waitForFunction(
			([times, pause]) => performance.now() - times[0] >= pause,
			[times, pause] as const,
			{ polling: 10 },
		);
		await page.keyboard.press("Enter");
		await page.waitForTimeout(200);
		const [first, second] = await times.jsonValue();
		return second - first;
	};
	/** From here on it is another press (`AgentPanel`). */
	const LATE = 600;
	const DRAFT = "Half a thou";
	test("after a choice in a menu sends no draft, with whichever key that was chosen", async ({
		page,
	}) => {
		await open(page);
		await field(page).fill(DRAFT);
		for (const [key, arrow, chosen] of [
			[" ", "ArrowUp", "Read only"],
			["Enter", "ArrowDown", "Ask first"],
		]) {
			await limits(page).press("Enter");
			// A key that comes before the menu has focus goes nowhere, and the entry that is ticked has it a moment after the first one.
			await expect(
				page.locator("[role=menuitemradio][aria-checked=true]"),
			).toBeFocused();
			await page.keyboard.press(arrow);
			// The menu moves its focus a moment after the arrow: a key at once would choose the entry before.
			await expect(
				page.getByRole("menuitemradio", { name: new RegExp(`^${chosen}`) }),
			).toBeFocused();
			await page.keyboard.press(key);
			await expect(field(page)).toBeFocused();
			await page.keyboard.press("Enter");
			await page.waitForTimeout(200);
			expect(await sent(page)).toBe(0);
			await expect(field(page)).toHaveText(DRAFT);
			await expect(limits(page)).toContainText(chosen);
		}
	});
	const sent = async (page: Page) =>
		(await asked(page)).filter(({ route }) => route === "sendMessage").length;

	for (const pause of [120, 350, 500])
		test(`${pause} ms after one on Try again sends no draft`, async ({
			page,
		}) => {
			const again = composer(page).getByRole("button", { name: "Try again" });
			// On a busy machine the second one can come so late that it is meant for the draft: then it is done anew, and where that does not
			// help nothing can be told here.
			let gap = LATE;
			for (let tries = 0; tries < 3 && gap >= LATE; tries++) {
				await open(page);
				await say(page, "First");
				await expect(turns(page)).toHaveCount(1);
				await does(page, (service) => service.disconnect());
				await field(page).fill(DRAFT);
				await again.focus();
				gap = await twice(page, pause);
			}
			test.skip(gap >= LATE, "this machine is too slow for it");
			await expect(again).toHaveCount(0);
			await expect(field(page)).toBeFocused();
			await expect(field(page)).toHaveText(DRAFT);
			expect(await sent(page)).toBe(1);
			// Later an Enter there is meant for the draft.
			await page.waitForTimeout(700);
			await page.keyboard.press("Enter");
			await expect(field(page)).toHaveText("");
		});

	test("is told from the one of somebody who has just gone to the message box by Tab", async ({
		page,
	}) => {
		await open(page);
		await field(page).fill("All of it");
		await page.keyboard.press("Shift+Tab");
		await expect(field(page)).not.toBeFocused();
		await page.keyboard.press("Tab");
		await expect(field(page)).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(turns(page)).toContainText("You wrote: All of it");
	});

	test("on what stops the turn for tighter limits sends no draft", async ({
		page,
	}) => {
		let gap = LATE;
		for (let tries = 0; tries < 3 && gap >= LATE; tries++) {
			await open(page);
			await say(page, "Work");
			await field(page).fill(DRAFT);
			await limits(page).click();
			await page.getByRole("menuitemradio", { name: /^Read only/ }).click();
			await composer(page)
				.getByRole("button", { name: "Stop the turn and apply now" })
				.focus();
			gap = await twice(page, 250);
		}
		test.skip(gap >= LATE, "this machine is too slow for it");
		await expect(turns(page)).toContainText("Stopped by you");
		await expect(field(page)).toHaveText(DRAFT);
		expect(await sent(page)).toBe(1);
	});
});

test("an answer that fails while the person looks at another request leads back to its own", async ({
	page,
}) => {
	await open(page);
	await say(page, "Both touch a and touch b");
	await expect(card(page)).toContainText("touch a");
	await does(page, (service) => {
		service.waits(true);
		service.breaks("replyToRequest", {
			status: 409,
			code: "refused",
			detail: "The runtime is busy.",
			record: null,
		});
	});
	const heard = await hears(page);
	await answer(page, "Allow once");
	await card(page).getByRole("button", { name: "Next request" }).click();
	await expect(card(page)).toContainText("touch b");
	await does(page, (service) => service.waits(false));
	const line = composer(page).getByText(
		"An answer that you gave before counts for nothing yet.",
	);
	await expect(line).toBeVisible();
	expect((await heard()).join()).toContain("The runtime is busy.");
	await expect(card(page)).toContainText("touch b");
	// Its own card says it, and is not spoken of there as another one.
	await card(page).getByRole("button", { name: "Previous request" }).click();
	await expect(card(page)).toContainText("The runtime is busy.");
	await expect(line).toHaveCount(0);
	await card(page).getByRole("button", { name: "Next request" }).click();
	await expect(line).toBeVisible();
	await composer(page).getByRole("button", { name: "Show" }).click();
	await expect(card(page)).toContainText("touch a");
	await expect(card(page)).toContainText("The runtime is busy.");
	await expect(line).toHaveCount(0);
});

test("a failed answer makes room for what an answer does, once the person goes to one", async ({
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
	await answer(page, "Allow once");
	const words = card(page).locator("[data-slot=answers-say]");
	await expect(words).toContainText("The runtime is busy.");
	// A hand is never quite still.
	const box = await card(page)
		.getByRole("button", { name: "Allow once" })
		.boundingBox();
	if (!box) throw new Error("no answer");
	const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
	await page.mouse.move(x + 3, y + 1);
	await page.mouse.move(x + 6, y);
	await page.waitForTimeout(100);
	await expect(words).toContainText("The runtime is busy.");
	await card(page)
		.getByRole("button", { name: /session/ })
		.hover();
	await expect(words).not.toContainText("busy");
	await expect(words).toContainText("exactly this command");
	await page.mouse.move(0, 0);
	await expect(words).toContainText("The runtime is busy.");
});

test.describe("the first answer counts", () => {
	const waits = (page: Page) => does(page, (service) => service.waits(true));
	const goesOn = (page: Page) => does(page, (service) => service.waits(false));
	const answers = async (page: Page) =>
		(await asked(page)).filter(({ route }) => route === "replyToRequest");

	test("and none is begun while it is on its way", async ({ page }) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await waits(page);
		await answer(page, "Allow once");
		// As long as the answers of any request wait for whoever sees it for the first time.
		await page.waitForTimeout(1200);
		await card(page)
			.getByRole("button", { name: "Deny…" })
			.click({ force: true });
		await page.waitForTimeout(200);
		// Now, and not only once the card has gone.
		expect(await card(page).getByRole("textbox").count()).toBe(0);
		await expect(card(page)).toContainText("Your answer is on its way.");
		await goesOn(page);
		await expect(turns(page)).toContainText("Done.");
		expect(await answers(page)).toHaveLength(1);
	});

	test("and an Enter in its reason gives no other one", async ({ page }) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await answer(page, "Deny…");
		await page.keyboard.type("Keep it");
		await page.waitForTimeout(1100);
		await waits(page);
		await page.keyboard.press("Enter");
		await page.waitForTimeout(1300);
		await page.keyboard.press("Enter");
		await page.waitForTimeout(200);
		await expect(card(page)).toContainText("Your answer is on its way.");
		await goesOn(page);
		await expect(turns(page)).toContainText("Then I leave it.");
		expect(await answers(page)).toHaveLength(1);
	});
});

test.describe("focus after an answer", () => {
	test("goes on at once to what came of it, and stays with whoever writes when the turn ends", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await does(page, (service) => {
			service.runsFor = 1200;
		});
		const once = card(page).getByRole("button", { name: "Allow once" });
		await expect(once).not.toHaveAttribute("aria-disabled");
		await once.focus();
		await page.waitForTimeout(1100);
		await page.keyboard.press("Enter");
		await expect(card(page)).toHaveCount(0);
		expect(await focusIn(page)).toBe("agent-turn");
		await field(page).click();
		await field(page).pressSequentially("Then plot it by group", { delay: 90 });
		await expect(turns(page)).toContainText("Done.");
		await expect(field(page)).toBeFocused();
		await expect(field(page)).toHaveText("Then plot it by group");
	});

	test("is left where the person has gone while it was on its way", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (service) => service.waits(true));
		await answer(page, "Allow once");
		await field(page).click();
		await field(page).pressSequentially("Then plot");
		await does(page, (service) => service.waits(false));
		await field(page).pressSequentially(" it", { delay: 90 });
		await expect(card(page)).toHaveCount(0);
		await expect(turns(page)).toContainText("Done.");
		await expect(field(page)).toBeFocused();
		await expect(field(page)).toHaveText("Then plot it");
	});

	test("goes to the next request, and to the message box after a stop", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Both touch a and touch b");
		await expect(card(page)).toContainText("touch a");
		const press = async (name: string) => {
			const button = card(page).getByRole("button", { name });
			await expect(button).not.toHaveAttribute("aria-disabled");
			await button.focus();
			await page.keyboard.press("Enter");
		};
		await press("Allow once");
		await expect(card(page)).toContainText("touch b");
		expect(await focusIn(page)).toBe("request-card");
		await press("Deny and stop");
		await expect(field(page)).toBeFocused();
	});

	test("goes from one of Studio's own requests to the next after a stop, which ended none of them", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Own Figure-1 and Figure-2");
		await expect(card(page)).toContainText("Figure-1");
		await panel(page)
			.getByRole("button", { name: "Stop", exact: true })
			.click();
		await expect(turns(page)).toContainText("Stopped");
		const press = async () => {
			const once = card(page).getByRole("button", { name: "Allow once" });
			await expect(once).not.toHaveAttribute("aria-disabled");
			await once.focus();
			await page.keyboard.press("Enter");
		};
		await press();
		await expect(card(page)).toContainText("Figure-2");
		expect(await focusIn(page)).toBe("request-card");
		await press();
		await expect(card(page)).toHaveCount(0);
		expect(await focusIn(page)).toBe("agent-turn");
	});

	test("stays in the message box with whoever answers with the pointer while they write", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Both touch a and touch b");
		await expect(card(page)).toContainText("touch a");
		await field(page).pressSequentially("Then ");
		await answer(page, "Allow once");
		await expect(card(page)).toContainText("touch b");
		await page.keyboard.type("plot ");
		// Where the pointer has not moved, the press could be the second one of the last.
		await page.mouse.move(0, 0);
		await answer(page, "Allow once");
		// Of the whole panel: the card says why, where a press did not count.
		await expect(panel(page)).toContainText("Done.");
		await page.keyboard.type("it");
		await expect(field(page)).toHaveText("Then plot it");
	});

	test("is not taken by a request that somebody else answers", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await field(page).click();
		await does(page, (service) => {
			void service.routes.replyToRequest("session-1", "approval-1", {
				option: "allow-once",
			});
		});
		await expect(turns(page)).toContainText("Done.");
		await expect(field(page)).toBeFocused();
	});
});

test.describe("a held message", () => {
	const hold = async (page: Page) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await say(page, "First after");
		await expect(held(page)).toContainText("First after");
	};
	for (const how of ["Edit", "Withdraw"])
		test(`is not lost where ${how} is told of long after its answer was lost`, async ({
			page,
		}) => {
			await hold(page);
			await does(page, (service) => {
				service.tells(false);
				service.breaks("withdrawMessage", undefined, true);
			});
			await held(page).getByRole("button", { name: how }).click();
			await expect(composer(page)).toContainText("still held", {
				timeout: 4000,
			});
			await does(page, (service) => service.tells(true));
			await expect(held(page)).toHaveCount(0);
			await expect(composer(page)).not.toContainText("still held");
			// The turn still runs: what is put back is held again.
			if (how === "Withdraw") {
				await panel(page).getByRole("button", { name: "Put back" }).click();
				await expect(held(page)).toHaveText(/First after/);
				return expect(field(page)).toHaveText("");
			}
			await expect(field(page)).toHaveText("First after");
			await page.waitForTimeout(200);
			await expect(field(page)).toHaveText("First after");
		});

	test("of a session that has been closed is back in the box, and not said to be held", async ({
		page,
	}) => {
		await hold(page);
		await does(page, (service) => {
			service.tells(false);
			service.end();
		});
		const heard = await hears(page);
		await held(page).getByRole("button", { name: "Edit" }).click();
		await page.waitForTimeout(300);
		await does(page, (service) => service.tells(true));
		await expect(field(page)).toHaveText("First after");
		await expect(held(page)).toHaveCount(0);
		await page.waitForTimeout(1600);
		await expect(composer(page)).not.toContainText("still held");
		expect((await heard()).join()).not.toMatch(/still held/i);
		await expect(field(page)).toHaveText("First after");
	});

	test("comes once where that is told before the reply is here", async ({
		page,
	}) => {
		await hold(page);
		await does(page, (service) => {
			const { withdrawMessage } = service.routes;
			Object.assign(service.routes, {
				withdrawMessage: async (session: string, message: string) => {
					const reply = await withdrawMessage(session, message);
					await new Promise((go) => setTimeout(go, 800));
					return reply;
				},
			});
		});
		await held(page).getByRole("button", { name: "Edit" }).click();
		await expect(field(page)).toHaveText("First after");
		await field(page).fill("Something else");
		await page.waitForTimeout(1000);
		await expect(field(page)).toHaveText("Something else");
	});

	test("that could not be taken back does not come later, when another window takes it back", async ({
		page,
	}) => {
		await hold(page);
		await does(page, (service) =>
			service.breaks("withdrawMessage", {
				status: 409,
				code: "refused",
				detail: "Not now.",
				record: null,
			}),
		);
		await held(page).getByRole("button", { name: "Edit" }).click();
		await expect(composer(page)).toContainText("Still held: Not now.");
		await does(page, (service) => {
			const held = service.events.find(({ kind }) => kind === "input.held");
			const { message_id } = (held?.data ?? {}) as { message_id: string };
			void service.routes.withdrawMessage("session-1", message_id);
		});
		await expect(held(page)).toHaveCount(0);
		await page.waitForTimeout(300);
		await expect(field(page)).toHaveText("");
	});

	test("whose words were back in the box and are gone from it comes back when the turn ends", async ({
		page,
	}) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await does(page, (service) => {
			service.tells(false);
			for (let i = 0; i < 3; i++)
				service.breaks("sendMessage", undefined, true);
		});
		await say(page, "First after");
		await expect(field(page)).toHaveText("First after", { timeout: 6000 });
		await field(page).fill("Something else");
		const heard = await hears(page);
		await does(page, (service) => service.tells(true));
		await expect(held(page)).toContainText("First after");
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(held(page)).toHaveCount(0);
		await expect(field(page)).toHaveText(/First after\s*Something else/);
		await expect(composer(page)).toContainText("Not sent");
		expect((await heard()).join()).toContain("Not sent");
	});

	test("whose words were changed in the box stands there once, whatever is told after it", async ({
		page,
	}) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await does(page, (service) => {
			service.tells(false);
			for (let i = 0; i < 3; i++)
				service.breaks("sendMessage", undefined, true);
		});
		await say(page, "First after");
		await expect(composer(page)).toContainText("may have this message", {
			timeout: 6000,
		});
		await field(page).press("End");
		await field(page).pressSequentially(", and more");
		await does(page, (service) => service.tells(true));
		await expect(composer(page)).toContainText("Studio holds this message");
		for (const preset of ["read-only", "project"] as const)
			await page.evaluate(
				(preset) =>
					window.shellDev?.service.routes.configureSession("session-1", {
						preset,
					}),
				preset,
			);
		await expect(composer(page)).toContainText(
			"From the next turn: Work in this project",
		);
		await panel(page)
			.getByRole("button", { name: "Stop", exact: true })
			.click();
		await expect(held(page)).toHaveCount(0);
		await expect(composer(page)).toContainText("Not sent");
		await expect(field(page)).toHaveText("First after, and more");
		await expect(composer(page)).not.toContainText("Studio holds");
	});

	test("that has come back by the time that it is told of says why, and not that it may be there", async ({
		page,
	}) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await does(page, (service) => {
			service.tells(false);
			for (let i = 0; i < 3; i++)
				service.breaks("sendMessage", undefined, true);
		});
		await say(page, "First after");
		await expect(composer(page)).toContainText("may have this message", {
			timeout: 6000,
		});
		await does(page, (service) => {
			service.end();
			service.tells(true);
		});
		await expect(composer(page)).toContainText(
			"Not sent: the session was closed",
		);
		await expect(composer(page)).not.toContainText("may have this message");
		await expect(field(page)).toHaveText("First after");
	});

	test("is not said to be with the agent, and its words stand in one place", async ({
		page,
	}) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		const lose = () =>
			does(page, (service) => {
				service.tells(false);
				for (let i = 0; i < 3; i++)
					service.breaks("sendMessage", undefined, true);
			});
		await lose();
		await say(page, "First after");
		await expect(composer(page)).toContainText("may have this message", {
			timeout: 6000,
		});
		await does(page, (service) => service.tells(true));
		await expect(held(page)).toContainText("First after");
		await expect(field(page)).toHaveText("");
		// It is the person's again, and what they have written to it since stays theirs.
		await held(page).getByRole("button", { name: "Edit" }).click();
		await expect(field(page)).toHaveText("First after");
		await lose();
		await field(page).press("Enter");
		await expect(composer(page)).toContainText("may have this message", {
			timeout: 6000,
		});
		await field(page).press("End");
		await field(page).pressSequentially(", and more");
		await does(page, (service) => service.tells(true));
		await expect(composer(page)).toContainText(
			"Studio holds this message already, as you sent it.",
		);
		await does(page, (service) => service.finish());
		await expect(composer(page)).toContainText(
			"The agent has this message already, as you sent it.",
		);
		await expect(field(page)).toHaveText("First after, and more");
	});
});

test.describe("words that came back before the end of their message is told", () => {
	/** The runtime loses the message while nothing is heard of the session. */
	const lost = async (page: Page) => {
		await open(page);
		await say(page, "First");
		await expect(turns(page)).toHaveCount(1);
		await does(page, (service) => {
			service.tells(false);
			service.losesMessage();
		});
		await say(page, "Submit the job");
		await expect(composer(page)).toContainText("may have this message", {
			timeout: 4000,
		});
		await expect(field(page)).toHaveText("Submit the job");
	};

	test("do not come again once they have been sent again", async ({ page }) => {
		await lost(page);
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("");
		await does(page, (service) => service.tells(true));
		await expect(turns(page).last()).toContainText("You wrote: Submit the job");
		await page.waitForTimeout(300);
		await expect(field(page)).toHaveText("");
	});

	test("do not come into what the person writes instead", async ({ page }) => {
		await lost(page);
		await field(page).fill("Something else");
		await does(page, (service) => service.tells(true));
		await page.waitForTimeout(500);
		await expect(field(page)).toHaveText("Something else");
	});
});

test("a turn is not tried again while another message is on its way, and that is said", async ({
	page,
}) => {
	await open(page);
	await say(page, "Fail");
	const again = turns(page).getByRole("button", { name: /^(Try again|Retry)/ });
	await expect(again).toBeVisible();
	await does(page, (service) => service.waits(true));
	await say(page, "Hello");
	await again.click();
	const line = "Not sent again: your last message is still on its way.";
	await expect(composer(page)).toContainText(line);
	await does(page, (service) => service.waits(false));
	await expect(turns(page)).toContainText(["Fail", "You wrote: Hello"]);
	await expect(composer(page)).not.toContainText(line);
	expect(await got(page)).toEqual(["Fail", "Hello"]);
});

test("a service that has gone is noticed with the first thing asked of it, and trying again says no more than is known", async ({
	page,
}) => {
	await open(page);
	await say(page, "First");
	await expect(turns(page)).toHaveCount(1);
	await does(page, (service) => service.isThere(false));
	await say(page, "Second");
	await expect(field(page)).toHaveText("Second", { timeout: 6000 });
	const lost = composer(page).getByText("What you see may be out of date");
	await expect(lost).toBeVisible();
	// It asks at once, and not only the next time that the window does so by itself.
	const asks = await composer(page)
		.getByRole("button", { name: "Try again" })
		.evaluate(async (button: HTMLElement) => {
			const asked = () => window.shellDev?.service.asked.length ?? 0;
			const before = asked();
			button.click();
			await new Promise((passed) => setTimeout(passed, 50));
			return asked() - before;
		});
	expect(asks).toBeGreaterThan(0);
	// The shell says that the stream is open, and nobody is there.
	await page.waitForTimeout(600);
	await expect(lost).toBeVisible();
	// The window tries by itself as well: here nobody presses.
	await does(page, (service) => service.isThere(true));
	await expect(lost).toHaveCount(0, { timeout: 12_000 });
	await field(page).press("Enter");
	await expect(turns(page)).toHaveCount(2);
});

test.describe("a service that has gone is noticed too", () => {
	const lost = (page: Page) =>
		composer(page).getByText("What you see may be out of date");

	test("with a choice of limits", async ({ page }) => {
		await open(page);
		await does(page, (service) => service.isThere(false));
		await limits(page).click();
		await page.getByRole("menuitemradio", { name: /^Read only/ }).click();
		await expect(lost(page)).toBeVisible({ timeout: 9000 });
	});

	test("with an answer", async ({ page }) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (service) => service.isThere(false));
		await answer(page, "Allow once");
		await expect(lost(page)).toBeVisible({ timeout: 9000 });
	});
});

test("that nobody is told anything is said once, and again to whoever tries it again", async ({
	page,
}) => {
	test.setTimeout(40_000);
	await open(page);
	await say(page, "Work");
	const live = turns(page).locator("[data-slot=live-line]");
	await expect(live).toContainText("Running: sleep 60");
	const heard = await hears(page);
	const times = async () =>
		(await heard()).filter((words) => words.includes("out of date")).length;
	await does(page, (service) => {
		for (let i = 0; i < 3; i++)
			service.breaks("followSession", {
				status: null,
				code: null,
				detail: "The service cannot be reached.",
				record: null,
			});
		service.disconnect();
	});
	await expect.poll(times).toBe(1);
	const follows = () =>
		page.evaluate(
			() =>
				window.shellDev?.service.asked.filter(
					({ route }) => route === "followSession",
				).length,
		);
	const before = (await follows()) ?? 0;
	// It is tried again by itself, and that is no news.
	await expect.poll(follows, { timeout: 9000 }).toBe(before + 1);
	await page.waitForTimeout(500);
	expect(await times()).toBe(1);
	await composer(page).getByRole("button", { name: "Try again" }).click();
	await expect.poll(times).toBe(2);
	// Until something has been told, no clock goes on for what may be over.
	await does(page, (service) => {
		service.late = 1500;
		service.delay = 1500;
	});
	await composer(page).getByRole("button", { name: "Try again" }).click();
	await expect.poll(times).toBe(3);
	await composer(page).getByRole("button", { name: "Try again" }).click();
	await page.waitForTimeout(700);
	await expect(live).toHaveText("Last known: Running: sleep 60");
	await expect(live).toContainText(/^Running: sleep 60· \d:\d\d$/, {
		timeout: 9000,
	});
	expect(await times()).toBe(3);
});

test("a connection that was lost comes back by itself, and until then nothing goes on for show", async ({
	page,
}) => {
	await open(page);
	await does(page, (service) => {
		service.losesCommands = true;
	});
	await say(page, "Work");
	const live = turns(page).locator("[data-slot=live-line]");
	await expect(live).toContainText(/^Running: sleep 60· \d:\d\d$/);
	const heard = await hears(page);
	await does(page, (service) => service.disconnect());
	await expect(live).toHaveText("Last known: Running: sleep 60");
	await panel(page).getByRole("button", { name: "Stop" }).click();
	await expect(live).toHaveText(
		"Stop asked for. Studio is not told whether it has stopped.",
	);
	await expect(turns(page)).toContainText("Stopped by you", { timeout: 9000 });
	await expect(turns(page)).toContainText("1 command may still be running");
	await expect(composer(page)).not.toContainText("out of date");
	await expect
		.poll(heard)
		.toContain(
			"Stopped by you. No change was reported. 1 command may still be running",
		);
	expect(
		(await heard()).filter((words) => words.includes("out of date")),
	).toHaveLength(1);
});

test("a service that says nothing while the agent works is asked whether it is there", async ({
	page,
}) => {
	await open(page);
	await say(page, "Work");
	const live = turns(page).locator("[data-slot=live-line]");
	await expect(live).toContainText(/^Running: sleep 60/);
	await does(page, (service) => service.isThere(false));
	await expect(live).toHaveText("Last known: Running: sleep 60", {
		timeout: 15_000,
	});
	await expect(composer(page)).toContainText("What you see may be out of date");
	await does(page, (service) => service.isThere(true));
	await expect(live).toContainText(/^Running: sleep 60/, { timeout: 9000 });
	await expect(composer(page)).not.toContainText("out of date");
});

test.describe("what is in doubt is not any more once the session has been read again:", () => {
	test("an answer that never came is said to be missing, and the next one counts", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await does(page, (service) => service.isThere(false));
		await answer(page, "Allow once");
		await expect(card(page)).toContainText(
			"Studio does not know whether your answer reached the agent",
			{ timeout: 9000 },
		);
		const heard = await hears(page);
		await does(page, (service) => service.isThere(true));
		const missing =
			"Your answer has not reached the agent. It still waits for one.";
		await expect(card(page)).toContainText(missing, { timeout: 9000 });
		await expect(card(page)).not.toContainText("does not know");
		expect(await heard()).toContain(missing);
		await answer(page, "Allow once");
		await expect(turns(page)).toContainText("Done.");
	});

	test("a stop that never came is said to have stopped nothing, and the next one counts", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await does(page, (service) => service.isThere(false));
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(composer(page)).toContainText(
			"Studio does not know whether the turn is stopped",
			{ timeout: 9000 },
		);
		await does(page, (service) => service.isThere(true));
		await expect(composer(page)).toContainText(
			"The turn still runs. Studio does not know whether your Stop arrived.",
			{ timeout: 9000 },
		);
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(turns(page)).toContainText("Stopped by you");
		await expect(composer(page)).not.toContainText("still runs");
	});
});

test("a session that is closed while it asks and holds a message says why it ended, and gives the words back", async ({
	page,
}) => {
	await open(page, "none");
	await say(page, "Run touch one.txt");
	await expect(card(page)).toBeVisible();
	await say(page, "Then plot it");
	await does(page, (service) => service.end());
	await expect(card(page)).toHaveCount(0);
	await expect(turns(page)).toContainText("Interrupted");
	await expect(turns(page)).toContainText("The session was closed");
	await expect(turns(page)).toContainText("Cancelled: the session was closed");
	await expect(field(page)).toHaveText("Then plot it");
});

test.describe("a stop", () => {
	test("whose answer was lost is not in doubt any more once it is told", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await does(page, (service) => {
			service.tells(false);
			service.breaks("interruptSession", undefined, true);
		});
		await panel(page).getByRole("button", { name: "Stop" }).click();
		const doubt = composer(page).getByText(
			"Studio does not know whether the turn is stopped",
		);
		await expect(doubt).toBeVisible();
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toContainText("Stopped by you");
		await expect(doubt).toHaveCount(0);
		// It is never asked for a second time: it would end the turn that has begun since.
		expect(
			(await asked(page)).filter(({ route }) => route === "interruptSession"),
		).toHaveLength(1);
	});

	test("whose reply was lost is not in doubt where it is told of a moment later", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		const heard = await hears(page);
		await does(page, (service) => {
			service.tells(false);
			service.breaks("interruptSession", undefined, true);
		});
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await page.waitForTimeout(400);
		await expect(composer(page)).not.toContainText("does not know");
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toContainText("Stopped by you");
		expect((await heard()).join()).not.toContain("does not know");
	});

	test("that the end of the turn was quicker than says nothing of what is being written", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await field(page).fill("And then");
		await does(page, (service) => {
			service.tells(false);
			service.finish();
		});
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await page.waitForTimeout(100);
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toContainText("Done.");
		await expect(field(page)).toHaveText("And then");
		await expect(composer(page)).not.toContainText("Not sent");
	});
});

test("a choice whose reply was lost is not in doubt where the service has told of it", async ({
	page,
}) => {
	await open(page);
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	const heard = await hears(page);
	await does(page, (service) => {
		for (let i = 0; i < 3; i++)
			service.breaks("configureSession", undefined, true);
	});
	await limits(page).click();
	await page.getByRole("menuitemradio", { name: /^Read only/ }).click();
	await expect(composer(page)).toContainText("From the next turn");
	await expect.poll(async () => (await asked(page)).length).toBe(4);
	await page.waitForTimeout(600);
	expect((await heard()).join()).not.toContain("does not know");
	await expect(composer(page)).not.toContainText("does not know");
});

test("limits that are chosen as a turn has just ended are the next one's, and the window shows them", async ({
	page,
}) => {
	await open(page);
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	await does(page, (service) => {
		service.tells(false);
		service.finish();
	});
	await limits(page).click();
	await page.getByRole("menuitemradio", { name: /^Read only/ }).click();
	await page.waitForTimeout(1700);
	await does(page, (service) => service.tells(true));
	await expect(turns(page)).toContainText("Done.");
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);
});

test("an approval that was revoked is gone, whatever else is lost", async ({
	page,
}) => {
	await open(page);
	await say(page, "Run touch one.txt");
	await answer(page, /session/);
	await expect(turns(page)).toContainText("Done.");
	await limits(page).click();
	await page.getByRole("menuitem", { name: /Permissions/ }).click();
	await does(page, (service) => {
		for (let i = 0; i < 9; i++) service.breaks("sessionApprovals");
		service.breaks("revokeApproval", undefined, true);
	});
	await page.getByRole("button", { name: /^Revoke/ }).click();
	await expect(page.getByRole("button", { name: /^Revoke/ })).toHaveCount(0);
	await page.waitForTimeout(1000);
	await expect(composer(page)).not.toContainText("revoked");
	// It does not stand there as one that ended by itself either.
	await expect(page.locator("[data-slot=permission-list]")).not.toContainText(
		"touch one.txt",
	);
});

test("an approval whose revocation never came is said to be in force still", async ({
	page,
}) => {
	await open(page);
	await say(page, "Run touch one.txt");
	await answer(page, /session/);
	await expect(turns(page)).toContainText("Done.");
	await limits(page).click();
	await page.getByRole("menuitem", { name: /Permissions/ }).click();
	await does(page, (service) => {
		for (let i = 0; i < 3; i++) service.breaks("revokeApproval");
	});
	await page.getByRole("button", { name: /^Revoke/ }).click();
	await expect(composer(page)).toContainText(
		"Your approval is still in force. Studio does not know whether your Revoke arrived.",
		{ timeout: 9000 },
	);
	await expect(page.getByRole("button", { name: /^Revoke/ })).toHaveCount(1);
});

test("a service is asked whether it is there while the agent works, and left alone while nothing runs", async ({
	page,
}) => {
	await open(page);
	await page.clock.install();
	const reads = () =>
		page.evaluate(
			() =>
				(window.shellDev?.service.asked ?? []).filter(
					({ route }) => route === "readSession",
				).length,
		);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	const before = await reads();
	await page.clock.runFor(35_000);
	expect(await reads()).toBe(before);
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(2);
	await page.clock.runFor(35_000);
	await expect.poll(reads).toBeGreaterThan(before + 1);
});

test("whoever does not look hears what happens, once", async ({ page }) => {
	await open(page, "none");
	const heard = await hears(page);
	await say(page, "Run touch one.txt");
	await expect(card(page)).toBeVisible();
	await say(page, "And then");
	await expect(held(page)).toHaveCount(1);
	await answer(page, "Allow once");
	await expect(turns(page)).toHaveCount(2);
	await expect(turns(page).nth(1)).toContainText("You wrote: And then");
	await does(page, (service) =>
		service.breaks("sendMessage", {
			status: 409,
			code: "refused",
			detail: "Codex is not signed in.",
			record: null,
		}),
	);
	await say(page, "More");
	await expect(field(page)).toHaveText("More");
	const all = await heard();
	const times = (words: RegExp) => all.filter((one) => words.test(one)).length;
	expect(times(/asks to run touch one\.txt/)).toBe(1);
	expect(times(/^Message held$/)).toBe(1);
	expect(times(/^Not sent: Codex is not signed in\.$/)).toBe(1);
	expect(times(/done|finished|completed/i)).toBeGreaterThan(0);
});
