// The agent panel as a service feeds it (`src/workspace/agent/useLiveSession.ts`): a person writes, answers and stops, and what
// they see is what the service told. The service is pretended (`src/workspace/dev/serviceStandIn.ts`); all that is drawn, and all
// that follows it, is what the window has.
import { expect, type Page, test } from "@playwright/test";
import type { ServiceStandIn } from "../src/workspace/dev/serviceStandIn";
import { openShell } from "./shell-page";

const panel = (page: Page) => page.locator('[data-region="agent"]');
const field = (page: Page) =>
	panel(page).getByRole("textbox", { name: /^Message/ });
const composer = (page: Page) => page.locator("[data-slot=composer]");
const turns = (page: Page) => page.locator("[data-slot=agent-turn]");
const held = (page: Page) =>
	page.locator("[data-slot=person-message][data-state=held]");
const card = (page: Page) => page.locator("[data-slot=request-card]");

async function open(page: Page, service: "steer" | "queue" | "none" = "steer") {
	await openShell(page, { width: 1280, height: 800, service });
	await expect(field(page)).toBeVisible();
}
async function say(page: Page, text: string) {
	await field(page).fill(text);
	await field(page).press("Enter");
}
const limits = (page: Page) =>
	panel(page).getByRole("button", { name: /^Limits: / });
/** The answers of a request count from a second after they came into view, and so does a message to a question. */
async function answer(page: Page, name: string | RegExp) {
	const button = card(page).getByRole("button", { name });
	await expect(button).not.toHaveAttribute("aria-disabled");
	await button.click();
}
/** Does this to the service of the page. */
const does = (page: Page, what: (service: ServiceStandIn) => void) =>
	page.evaluate(
		`(${what.toString()})(window.shellDev.service)`,
	) as Promise<void>;
/** What the window asked the service for, in order, without what it asks by itself. */
const asked = (page: Page) =>
	page.evaluate(() =>
		(window.shellDev?.service.asked ?? [])
			.filter(
				({ route }) =>
					!["followSession", "readSession", "sessionApprovals"].includes(route),
			)
			.map(({ route, with: [, ...rest] }) => ({ route, rest })),
	);

test("a message is answered, and nothing is offered that the session cannot do", async ({
	page,
}) => {
	await open(page);
	await expect(panel(page).getByRole("button", { name: "Attach" })).toHaveCount(
		0,
	);
	await expect(
		panel(page).getByRole("button", { name: "Use an example question" }),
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
	});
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
		await does(page, (service) => {
			service.delay = 300;
		});
		await card(page).getByRole("button", { name: "Allow once" }).dblclick();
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
		await does(page, (service) => {
			service.delay = 1500;
		});
		await answer(page, "Allow once");
		const words = card(page).locator("[data-slot=under-the-answers]");
		await expect(words).toHaveText("Your answer is on its way.");
		const once = card(page).getByRole("button", { name: "Allow once" });
		await expect(once).toHaveAttribute("aria-disabled", "true");
		// Another press says nothing else, and gives no other answer.
		await card(page)
			.getByRole("button", { name: "Deny and stop" })
			.click({ force: true });
		await expect(words).toHaveText("Your answer is on its way.");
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
		const words = card(page).locator("[data-slot=under-the-answers]");
		await expect(words).toHaveText(
			"Your answer did not reach the agent: The runtime is busy.",
		);
		// It stays, and nothing else comes under the pointer.
		expect(await once.boundingBox()).toEqual(place);
		await page.mouse.move(0, 0);
		await expect(words).toContainText("The runtime is busy.");
		await answer(page, "Allow once");
		await expect(turns(page)).toContainText("Done.");
		await expect(card(page)).toHaveCount(0);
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
		await expect(
			card(page).locator("p:not([role=status])", { hasText: "did not reach" }),
		).toHaveCount(1);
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
		await say(page, "Ask which colour");
		await expect(card(page)).toContainText("Which colour?");
		await expect(
			card(page).getByRole("button", { name: "Deny and stop" }),
		).not.toHaveAttribute("aria-disabled");
		await say(page, "Blue, as before");
		await expect(turns(page)).toHaveCount(2);
		await expect(turns(page).nth(1)).toContainText(
			"You wrote: Blue, as before",
		);
		const routes = (await asked(page)).map(({ route }) => route);
		expect(routes).toEqual(["sendMessage", "replyToRequest", "sendMessage"]);
	});
});

test.describe("a turn", () => {
	test("that is stopped says who stopped it", async ({ page }) => {
		await open(page);
		await say(page, "Work");
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(turns(page)).toContainText("Stopped by you");
	});

	test("that could not be stopped goes on, and says why", async ({ page }) => {
		await open(page);
		await say(page, "Work");
		await expect(
			panel(page).getByRole("button", { name: "Stop" }),
		).toBeVisible();
		await does(page, (service) => service.breaks("interruptSession"));
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(composer(page)).toContainText(
			"Studio does not know whether the turn is stopped: The service did not answer.",
		);
		// It is not asked again by itself: by then another turn may have begun.
		await page.waitForTimeout(900);
		expect(
			(await asked(page)).filter(({ route }) => route === "interruptSession"),
		).toHaveLength(1);
		await panel(page).getByRole("button", { name: "Stop" }).click();
		await expect(turns(page)).toContainText("Stopped by you");
	});

	test("that fails says so in the runtime's words", async ({ page }) => {
		await open(page);
		await say(page, "Fail");
		await expect(turns(page)).toContainText("The model is overloaded.");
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

test("a message that is taken back is there again, also where the reply to that is lost", async ({
	page,
}) => {
	await open(page, "none");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	await say(page, "First after");
	await does(page, (service) =>
		service.breaks("withdrawMessage", undefined, true),
	);
	await held(page).getByRole("button", { name: "Edit" }).click();
	await expect(field(page)).toHaveText("First after");
	await expect(held(page)).toHaveCount(0);
	await expect(composer(page)).not.toContainText("still held");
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
	await does(page, (service) => {
		void service.routes.sendMessage("session-1", {
			message_id: "from elsewhere",
			text: "Meanwhile",
		});
	});
	await composer(page).getByRole("button", { name: "Try again" }).click();
	await expect(turns(page)).toHaveCount(2);
	await expect(composer(page)).not.toContainText("out of date");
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
	// Alone it is asked for again, and nobody has to hear of it.
	await does(page, (service) => service.breaks("configureSession"));
	await choose(/^Ask first/);
	await expect(limits(page)).toHaveAccessibleName(/^Limits: Ask first/);
	expect(await asked(page)).toHaveLength(4);
});
