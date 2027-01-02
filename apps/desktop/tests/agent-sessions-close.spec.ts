// A session is closed by the person (docs/design/workspace-interaction.md, section 8): from its row in the sidebar, from the menu over the
// panel and from the palette. The service is pretended (`src/workspace/dev/sessionsStandIn.ts`).
import { expect, type Page, test } from "@playwright/test";
import { hold } from "./clock";
import { DEV } from "./components-page";
import { answer, card, field, turns } from "./live-panel";
import {
	asked,
	comesBack,
	does,
	head,
	holds,
	isClosedHere,
	newSession,
	open,
	row,
	rows,
	say,
} from "./sessions-page";
import { MOD } from "./shell-page";

test.use({ baseURL: DEV });

const notices = (page: Page) => page.locator("[data-sonner-toast]");
const closed = async (page: Page) =>
	((await asked(page, "closeSession")) as unknown as string[][]).map(
		([id]) => id,
	);
const entry = (page: Page, name: string) =>
	page.getByRole("menuitem", { name, exact: true });
/** The line at the end of the conversation. */
const line = (page: Page) => page.locator("[data-slot=session-closed]");
const limits = (page: Page) => page.getByRole("button", { name: /^Limits: / });
async function begins(page: Page, words = "Fold rna-7") {
	await open(page);
	await say(page, words);
	await expect(turns(page)).toHaveCount(1);
}

test("one at rest is closed from the menu over the panel, and its next message opens it again", async ({
	page,
}) => {
	await begins(page);
	await expect(turns(page)).toContainText("Done");
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toHaveText(/^Closed · \d\d:\d\d$/);
	await expect(line(page)).toBeInViewport();
	expect(await closed(page)).toEqual(["session-1"]);
	// What stands in the conversation is not told a second time.
	await page.waitForTimeout(300);
	expect(await notices(page).count()).toBe(0);
	// The person is where they were, and can read it.
	await expect(head(page)).toBeFocused();
	await expect(turns(page)).toHaveCount(1);
	// There is nothing left to close.
	await head(page).click();
	await expect(entry(page, "Rename")).toBeVisible();
	await expect(page.getByRole("menuitem", { name: /lose/ })).toHaveCount(0);
	await page.keyboard.press("Escape");
	await say(page, "And at 25 °C?");
	await expect(turns(page)).toHaveCount(2);
	await expect(line(page)).toBeEmpty();
	await head(page).click();
	await expect(entry(page, "Close session")).toBeVisible();
});

test("one that has not begun has nothing to close", async ({ page }) => {
	await open(page, { has: 1 });
	await newSession(page);
	await head(page).click();
	await expect(entry(page, "New session")).toBeVisible();
	await expect(page.getByRole("menuitem", { name: /lose/ })).toHaveCount(0);
});

test("one that works is stopped with it, and its menu says so", async ({
	page,
}) => {
	await begins(page, "Work");
	await head(page).click();
	await entry(page, "Stop and close session").click();
	// As with Stop, so that it is told what became of its command.
	await expect(turns(page)).toContainText("Stopped by you");
	await expect(turns(page)).toContainText("Stopped 1 command");
	await expect(turns(page)).not.toContainText("may still be running");
	await expect(line(page)).toHaveText(/^Closed · /);
	expect(await closed(page)).toEqual(["session-1"]);
});

test("what was allowed for it ends with it, and that is said", async ({
	page,
}) => {
	await begins(page, "Run touch one.txt");
	await head(page).click();
	// It waits for the person: that ends too.
	await expect(entry(page, "Stop and close session")).toBeVisible();
	await page.keyboard.press("Escape");
	await answer(page, "Allow for this session");
	await expect(turns(page)).toContainText("Done");
	await expect(limits(page)).toHaveAccessibleName(/1 exception/);
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toHaveText(
		/^Closed · what you allowed has ended · \d\d:\d\d$/,
	);
	await expect(limits(page)).not.toHaveAccessibleName(/exception/);
	// It asks again.
	await say(page, "Run touch one.txt");
	await expect(card(page)).toBeVisible();
});

test("one that is not in the panel is closed from its row, and nothing else changes", async ({
	page,
}) => {
	await begins(page);
	await newSession(page);
	await say(page, "Work");
	await expect(rows(page)).toHaveCount(2);
	await row(page, /^Fold rna-7/).hover();
	await page.getByRole("button", { name: /^Actions for Fold/ }).click();
	// To rename one is what its menu is opened for most.
	await expect(page.getByRole("menuitem")).toHaveText([
		/^Rename/,
		"Close session",
	]);
	await entry(page, "Close session").click();
	await expect(notices(page)).toHaveText("“Fold rna-7” is closed.");
	await expect(line(page)).toBeEmpty();
	expect(await closed(page)).toEqual(["session-1"]);
	await expect(head(page)).toContainText("Work");
	await expect(
		page.getByRole("button", { name: "Stop", exact: true }),
	).toBeVisible();
	await row(page, /^Fold rna-7/).click({ button: "right" });
	await expect(page.getByRole("menuitem")).toHaveText([/^Rename/]);
	await page.keyboard.press("Escape");
	await row(page, /^Work/).click({ button: "right" });
	await expect(page.getByRole("menuitem")).toHaveText([
		/^Rename/,
		"Stop and close session",
	]);
	await page.keyboard.press("Escape");
	// It is told there too, for whoever comes to it.
	await row(page, /^Fold rna-7/).click();
	await expect(line(page)).toHaveText(/^Closed · /);
});

test("the palette closes the one in the panel, by its name", async ({
	page,
}) => {
	await begins(page);
	await expect(turns(page)).toContainText("Done");
	await page.keyboard.press(`${MOD}+k`);
	await page.keyboard.type("close");
	await page.getByRole("option", { name: /^Close “Fold rna-7”/ }).click();
	await expect(line(page)).toContainText("Closed");
	expect(await closed(page)).toEqual(["session-1"]);
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(2);
	await page.keyboard.press(`${MOD}+k`);
	await page.keyboard.type("close");
	await expect(
		page.getByRole("option", { name: /^Stop and close “Fold rna-7”/ }),
	).toBeVisible();
});

/** The next times that one is closed it goes on, for these reasons. */
const breaks = (page: Page, ...reasons: string[]) =>
	page.evaluate((reasons) => {
		for (const detail of reasons)
			window.shellDev?.sessions.breaks("closeSession", {
				status: 500,
				code: null,
				detail,
				record: null,
			});
	}, reasons);

test("where it goes on the conversation says so with the reason, until it is closed", async ({
	page,
}) => {
	await begins(page);
	await breaks(page, "The runtime does not answer", "Nor now");
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toContainText(
		"Not closed. The runtime does not answer.",
	);
	await expect(row(page, /^Fold rna-7/)).toContainText("not closed");
	await expect(row(page, /^Fold rna-7/)).toHaveAccessibleDescription(
		/The runtime does not answer\./,
	);
	await page.waitForTimeout(300);
	expect(await notices(page).count()).toBe(0);
	const again = line(page).getByRole("button", { name: "Try again" });
	await again.focus();
	await page.keyboard.press("Enter");
	await expect(line(page)).toContainText("Not closed. Nor now.");
	// The button was gone meanwhile, and the keyboard goes on in the message box.
	await expect(field(page)).toBeFocused();
	await again.click();
	await expect(line(page)).toHaveText(/^Closed · /);
	await expect(row(page, /^Fold rna-7/)).not.toContainText("not closed");
	expect(await closed(page)).toHaveLength(3);
});

test("what did not work is over once the session goes on, or somebody else has closed it", async ({
	page,
}) => {
	await begins(page);
	for (const goesOn of [true, false]) {
		await breaks(page, "The runtime does not answer");
		await head(page).click();
		await entry(page, "Close session").click();
		await expect(line(page)).toContainText("Not closed.");
		if (goesOn) await say(page, "And at 25 °C?");
		else await does(page, (sessions) => sessions.of("session-1").end());
		await expect(line(page)).toBeEmpty();
		await expect(row(page, /^Fold rna-7/)).toContainText("now");
	}
	await expect(turns(page)).toHaveCount(2);
});

test("nor is it said of one that was removed from the project since", async ({
	page,
}) => {
	await begins(page);
	await breaks(page, "The runtime does not answer");
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toContainText("Not closed.");
	await does(page, (sessions) => sessions.remove("session-1"));
	await comesBack(page);
	await expect(row(page, /^Fold rna-7/)).toContainText("removed");
	await expect(line(page)).toBeEmpty();
});

test("of one that is not in the panel a notice says it, however often it is tried again, and its row keeps it", async ({
	page,
}) => {
	await begins(page);
	await newSession(page);
	await say(page, "Is this stem conserved?");
	await expect(rows(page)).toHaveCount(2);
	await breaks(page, "The runtime does not answer", "Nor now");
	await row(page, /^Fold rna-7/).click({ button: "right" });
	await entry(page, "Close session").click();
	await expect(notices(page)).toContainText(
		"“Fold rna-7” was not closed. The runtime does not answer.",
	);
	await notices(page).getByRole("button", { name: "Try again" }).click();
	await expect(notices(page).last()).toContainText("Nor now.");
	// Pressing it takes its own notice away, and not the next one.
	await page.waitForTimeout(600);
	await expect(notices(page)).toHaveCount(1);
	await expect(notices(page)).toContainText("Nor now.");
	// Though the button of its menu is there.
	const word = row(page, /^Fold rna-7/).locator("[data-slot=row-value]");
	await expect(word).toHaveText("not closed");
	await row(page, /^Fold rna-7/).hover();
	const actions = page.getByRole("button", { name: /^Actions for Fold/ });
	await expect(actions).toHaveCSS("opacity", "1");
	await expect(word).toHaveCSS("opacity", "1");
	const [at, button] = [await word.boundingBox(), await actions.boundingBox()];
	expect((at?.x ?? 0) + (at?.width ?? 0)).toBeLessThanOrEqual(button?.x ?? 0);
	// When one was used gives way to it.
	await row(page, /^Is this stem/).hover();
	await expect(
		row(page, /^Is this stem/).locator("[data-slot=row-value]"),
	).toHaveCSS("opacity", "0");
	// The conversation has the reason, for whoever did not see the notice.
	await row(page, /^Fold rna-7/).click();
	await expect(line(page)).toContainText("Not closed. Nor now.");
	// What did not work before is over then, wherever it is tried again.
	await line(page).getByRole("button", { name: "Try again" }).click();
	await expect(line(page)).toContainText("Closed");
	await expect(notices(page)).toHaveCount(0);
});

test("where nobody can tell whether it is closed, that is said", async ({
	page,
}) => {
	await begins(page);
	await does(page, (sessions) => {
		sessions.breaks("closeSession");
		for (let i = 0; i < 3; i++) sessions.breaks("listSessions");
	});
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toContainText("May not have been closed.");
	await expect(row(page, /^Fold rna-7/)).toContainText("may be open");
});

test("the sign of one that is closed steps back, and its row says so to whoever does not see it", async ({
	page,
}) => {
	await begins(page);
	await newSession(page);
	await say(page, "Is this stem conserved?");
	await expect(rows(page)).toHaveCount(2);
	const looks = async (name: RegExp) => {
		const one = row(page, name);
		const opacity = await one
			.locator("svg")
			.first()
			.evaluate((sign) => getComputedStyle(sign).opacity);
		const tells = await one.evaluate((el) =>
			(el.getAttribute("aria-describedby") ?? "")
				.split(" ")
				.map((id) => document.getElementById(id)?.textContent ?? "")
				.concat(el.getAttribute("aria-description") ?? "")
				.join(" "),
		);
		return [opacity, tells.includes("Closed")];
	};
	expect(await looks(/^Fold rna-7/)).toEqual(["1", false]);
	await row(page, /^Fold rna-7/).click({ button: "right" });
	await entry(page, "Close session").click();
	await expect.poll(() => looks(/^Fold rna-7/)).toEqual(["0.6", true]);
	expect(await looks(/^Is this stem/)).toEqual(["1", false]);
	// Reading it does not open it, and its next message does.
	await row(page, /^Fold rna-7/).click();
	await expect(turns(page)).toHaveCount(1);
	expect(await looks(/^Fold rna-7/)).toEqual(["0.6", true]);
	await say(page, "And at 25 °C?");
	await expect(turns(page)).toHaveCount(2);
	await expect.poll(() => looks(/^Fold rna-7/)).toEqual(["1", false]);
});

test("a message that was sent while it was being closed is answered, and the line comes back after it", async ({
	page,
}) => {
	await begins(page);
	const { goesOn, isAsked } = await holds(page, "closeSession");
	await head(page).click();
	await entry(page, "Close session").click();
	await isAsked();
	await say(page, "And at 25 °C?");
	await expect(turns(page)).toHaveCount(2);
	await expect(turns(page).last()).toContainText("Done");
	await goesOn();
	await expect(line(page)).toHaveText(/^Closed · /);
	await page.waitForTimeout(300);
	await expect(line(page)).toHaveText(/^Closed · /);
});

test("what goes on before the answer to closing is there is not told as closed", async ({
	page,
}) => {
	await begins(page);
	const late = await page.evaluateHandle(() => {
		const { routes } = window.shellDev?.sessions ?? {};
		if (!routes) throw new Error("no service is pretended here");
		const closes = routes.closeSession;
		const waits: (() => void)[] = [];
		Object.assign(routes, {
			closeSession: async (id: string) => {
				await closes(id);
				await new Promise<void>((go) => waits.push(go));
			},
		});
		return waits;
	});
	await head(page).click();
	await entry(page, "Close session").click();
	await expect.poll(() => late.evaluate((waits) => waits.length)).toBe(1);
	await expect(line(page)).toHaveText("Closing…");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(2);
	await expect(turns(page).last()).toContainText("Running");
	// It does not say that beside a turn that runs.
	await expect(line(page)).toBeEmpty();
	await late.evaluate((waits) => {
		for (const go of waits) go();
	});
	await head(page).click();
	await expect(entry(page, "Stop and close session")).toBeVisible();
	await page.keyboard.press("Escape");
	expect(await line(page).textContent()).toBe("");
	expect(await notices(page).count()).toBe(0);
});

for (const [what, says] of [
	["closed", /^Closed · /],
	["not closed", "Not closed. The runtime does not answer."],
] as const)
	test(`opening a long one from its row keeps what came of closing it (${what})`, async ({
		page,
	}) => {
		await open(page, { has: 2 });
		await page.evaluate(async () => {
			const service = window.shellDev?.sessions.of("session-1");
			if (!service) throw new Error("no service is pretended here");
			const { routes } = service;
			for (let i = 0; i < 5; i++)
				await routes.sendMessage("session-1", {
					message_id: `m${i}`,
					text: `Earlier ${i}`,
				});
			// Its past comes piece by piece.
			const follows = routes.followSession;
			Object.assign(routes, {
				followSession: (
					id: string,
					after: number,
					hear: Parameters<typeof follows>[2],
				) => {
					let last = Promise.resolve();
					return follows(id, after, (event) => {
						last = last
							.then(() => new Promise<void>((go) => setTimeout(go, 15)))
							.then(() => hear(event));
					});
				},
			});
		});
		if (what === "not closed")
			await breaks(page, "The runtime does not answer");
		await rows(page).nth(1).click({ button: "right" });
		await entry(page, "Close session").click();
		await expect(notices(page)).toHaveCount(1);
		await rows(page).nth(1).click();
		await expect(line(page)).toContainText(says);
		await expect(turns(page)).toHaveCount(6);
		await page.waitForTimeout(300);
		await expect(line(page)).toContainText(says);
	});

test("where one breaks off that was not closed that is told as any other", async ({
	page,
}) => {
	await begins(page, "Work");
	await expect(turns(page)).toContainText("Running");
	await does(page, (sessions) =>
		sessions.of("session-1").breaks("interruptSession", {
			status: 500,
			code: null,
			detail: "It does not stop",
			record: null,
		}),
	);
	await breaks(page, "The runtime does not answer");
	await newSession(page);
	await row(page, /^Work/).click({ button: "right" });
	await entry(page, "Stop and close session").click();
	await expect(notices(page)).toContainText("“Work” was not closed.");
	await does(page, (sessions) => sessions.of("session-1").end());
	await expect(row(page, /^Work/)).toContainText("Interrupted");
});

for (const isEnded of [false, true])
	test(`one that somebody else goes on with before it is read here is not told as closed (${isEnded ? "and has ended again" : "and is open"})`, async ({
		page,
	}) => {
		await open(page, { has: 2 });
		await rows(page).nth(1).click({ button: "right" });
		await entry(page, "Close session").click();
		await expect(notices(page)).toHaveCount(1);
		await page.waitForTimeout(20);
		await page.evaluate(async (isEnded) => {
			const { sessions } = window.shellDev ?? {};
			await sessions?.routes.resumeSession(1, "session-1", {
				request_id: "elsewhere",
			});
			const service = sessions?.of("session-1");
			await service?.routes.sendMessage("session-1", {
				message_id: "elsewhere",
				text: "And at 25 °C?",
			});
			if (isEnded) service?.end();
		}, isEnded);
		await row(page, /^Is this stem/).click();
		await expect(turns(page)).toHaveCount(2);
		await page.waitForTimeout(300);
		expect(await line(page).textContent()).toBe("");
	});

test("where the service does not answer for a while, that it was not closed is said all the same", async ({
	page,
}) => {
	await begins(page);
	await expect(turns(page)).toContainText("Done");
	await does(page, (sessions) => sessions.of("session-1").isThere(false));
	await say(page, "And at 25 °C?");
	await expect(page.locator("[data-slot=composer]")).toContainText(
		"may be out of date",
		{ timeout: 6000 },
	);
	await breaks(page, "The service does not answer");
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toContainText("Not closed.");
	await expect(row(page, /^Fold rna-7/)).toContainText("not closed");
});

test("what is heard late and all at once does not leave it told as closed", async ({
	page,
}) => {
	await begins(page);
	await expect(turns(page)).toContainText("Done");
	await does(page, (sessions) => sessions.of("session-1").tells(false));
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toHaveText(/^Closed · /);
	await say(page, "Work");
	await page.waitForTimeout(300);
	await does(page, (sessions) => sessions.of("session-1").tells(true));
	await expect(turns(page).last()).toContainText("Running");
	await page.waitForTimeout(300);
	await expect(turns(page)).toHaveCount(2);
	expect(await line(page).textContent()).toBe("");
});

test("after closing the message box does not ask for the answer to a question any more", async ({
	page,
}) => {
	await begins(page, "Ask which colour");
	const asks = /^Write your answer/;
	await expect(field(page)).toHaveAttribute("placeholder", asks);
	await head(page).click();
	await entry(page, "Stop and close session").click();
	await expect(line(page)).toContainText("Closed");
	await expect(field(page)).not.toHaveAttribute("placeholder", asks);
});

test("a message on its way comes back, and does not open it again", async ({
	page,
}) => {
	await begins(page, "Work");
	await expect(turns(page)).toContainText("Running");
	const { goesOn, isAsked } = await holds(page, "sendMessage", "session-1");
	await say(page, "Work harder");
	await isAsked();
	await head(page).click();
	await entry(page, "Stop and close session").click();
	await expect.poll(() => closed(page)).toHaveLength(1);
	await goesOn();
	await expect(field(page)).toHaveText("Work harder");
	await expect(line(page)).toHaveText(/^Closed · /);
	await page.waitForTimeout(500);
	await expect(turns(page)).toHaveCount(1);
	// It opens it when the person sends it.
	await field(page).press("Enter");
	await expect(turns(page)).toHaveCount(2);
	await expect(line(page)).toBeEmpty();
});

test("nor does the first message of a turn that has not begun", async ({
	page,
}) => {
	await begins(page);
	await expect(turns(page)).toContainText("Done");
	const { goesOn, isAsked } = await holds(page, "sendMessage", "session-1");
	await say(page, "And at 25 °C?");
	await isAsked();
	await head(page).click();
	await entry(page, "Close session").click();
	await expect.poll(() => closed(page)).toHaveLength(1);
	await goesOn();
	await expect(field(page)).toHaveText("And at 25 °C?");
	await expect(page.locator("[data-slot=composer]")).toContainText(
		"Not sent: you closed the session before it had gone.",
	);
	await page.waitForTimeout(500);
	await expect(turns(page)).toHaveCount(1);
	await expect(line(page)).toHaveText(/^Closed · /);
});

test("once it is open again nothing says that it is closed, also where the message was refused", async ({
	page,
}) => {
	await begins(page);
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toHaveText(/^Closed · /);
	await isClosedHere(page, /Fold rna-7/);
	await does(page, (sessions) =>
		sessions.of("session-1").breaks("sendMessage", {
			status: 422,
			code: null,
			detail: "The model is not there",
			record: null,
		}),
	);
	const { goesOn, isAsked } = await holds(page, "resumeSession");
	await say(page, "And at 25 °C?");
	await isAsked();
	// While the message is on its way, too.
	await expect(line(page)).toBeEmpty();
	await goesOn();
	await expect(field(page)).toHaveText("And at 25 °C?");
	// The window has taken in that it is open.
	await expect(row(page, /Fold rna-7/)).not.toHaveAccessibleDescription(
		/Closed/,
	);
	await page.waitForTimeout(300);
	await expect(turns(page)).toHaveCount(1);
	expect(await line(page).textContent()).toBe("");
	await head(page).click();
	await expect(entry(page, "Close session")).toBeVisible();
	await page.keyboard.press("Escape");
	// Nor is it said again once somebody else has ended it.
	await field(page).press("Enter");
	await expect(turns(page)).toHaveCount(2);
	await does(page, (sessions) => sessions.of("session-1").end());
	await head(page).click();
	await expect(entry(page, "Close session")).toHaveCount(0);
	await expect(line(page)).toBeEmpty();
});

test("nor is it said of one that was closed from its row before it was read here, once it has gone on", async ({
	page,
}) => {
	await open(page, { has: 2 });
	await rows(page).nth(1).click({ button: "right" });
	await entry(page, "Close session").click();
	await expect.poll(() => closed(page)).toHaveLength(1);
	const [id] = (await closed(page)) as string[];
	await rows(page).nth(1).click();
	await expect(turns(page).first()).toContainText("Done");
	await expect(line(page)).toHaveText(/^Closed · /);
	const before = await turns(page).count();
	await say(page, "And at 25 °C?");
	await expect(turns(page)).toHaveCount(before + 1);
	await expect(line(page)).toBeEmpty();
	// Though it has only begun: the panel shows a message before the service has it, and then there would be nothing to end.
	await expect
		.poll(() =>
			page.evaluate((id) => window.shellDev?.sessions.of(id).got.at(-1), id),
		)
		.toBe("And at 25 °C?");
	await page.evaluate((id) => window.shellDev?.sessions.of(id).end(), id);
	// The window has heard of it: until then nothing could say so.
	await expect(
		rows(page).getByRole("button", { description: /Closed/ }),
	).toHaveCount(1);
	await head(page).click();
	await expect(entry(page, "Close session")).toHaveCount(0);
	await expect(line(page)).toBeEmpty();
});

test("a turn that only begins is stopped too before it is closed", async ({
	page,
}) => {
	await begins(page);
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toHaveText(/^Closed · /);
	await isClosedHere(page, /Fold rna-7/);
	const sends = await holds(page, "sendMessage", "session-1");
	const stops = await holds(page, "interruptSession", "session-1");
	await say(page, "Work");
	await sends.isAsked();
	await head(page).click();
	await entry(page, "Stop and close session").click();
	await sends.goesOn();
	await stops.isAsked();
	await page.waitForTimeout(300);
	expect(await closed(page)).toHaveLength(1);
	await stops.goesOn();
	await expect.poll(() => closed(page)).toHaveLength(2);
	await expect(turns(page).last()).toContainText("Stopped by you");
	await expect(line(page)).toHaveText(/^Closed · /);
	await expect(page.locator("[data-slot=composer]")).not.toContainText(
		"could not stop",
	);
});

test("where closing takes long the conversation says so, and there is nothing more to press", async ({
	page,
}) => {
	// By the page's own clock: a slow machine can take longer for these steps than closing may take before it is told.
	await page.clock.install();
	await begins(page);
	const { goesOn, isAsked } = await holds(page, "closeSession");
	await head(page).click();
	await expect(entry(page, "Close session")).toBeVisible();
	await hold(page);
	await entry(page, "Close session").click();
	await isAsked();
	await page.clock.runFor(400);
	expect(await line(page).textContent()).toBe("");
	await page.clock.runFor(200);
	await expect(line(page)).toHaveText("Closing…");
	await page.clock.resume();
	await expect(row(page, /^Fold rna-7/)).toContainText("closing…");
	await row(page, /^Fold rna-7/).hover();
	await expect(
		row(page, /^Fold rna-7/).locator("[data-slot=row-value]"),
	).toHaveCSS("opacity", "1");
	await head(page).click();
	await expect(entry(page, "Rename")).toBeVisible();
	await expect(page.getByRole("menuitem", { name: /lose/ })).toHaveCount(0);
	await page.keyboard.press("Escape");
	await goesOn();
	await expect(line(page)).toContainText("Closed");
});

test("one that was removed, or that another window has closed, has nothing to close", async ({
	page,
}) => {
	await begins(page);
	const menu = async () => {
		await head(page).click();
		await expect(entry(page, "New session")).toBeVisible();
		const count = await page.getByRole("menuitem", { name: /lose/ }).count();
		await page.keyboard.press("Escape");
		// The menu gives the focus back a moment later: an Enter in between would open it again.
		await expect(head(page)).toBeFocused();
		return count;
	};
	expect(await menu()).toBe(1);
	await does(page, (sessions) => sessions.of("session-1").end());
	await expect.poll(menu).toBe(0);
	await say(page, "And at 25 °C?");
	await expect(turns(page)).toHaveCount(2);
	await expect.poll(menu).toBe(1);
	await does(page, (sessions) => sessions.remove("session-1"));
	await comesBack(page);
	await expect(row(page, /^Fold rna-7/)).toContainText("removed");
	expect(await menu()).toBe(0);
});

test("what was allowed is that of the one that is closed, not of the one in the panel", async ({
	page,
}) => {
	await begins(page, "Run touch one.txt");
	await answer(page, "Allow for this session");
	await expect(turns(page)).toContainText("Done");
	await newSession(page);
	await say(page, "Fold rna-7");
	await expect(rows(page)).toHaveCount(2);
	await row(page, /^Run touch/).click({ button: "right" });
	await entry(page, "Close session").click();
	await expect(notices(page)).toHaveText(
		"“Run touch one.txt” is closed. What you allowed has ended.",
	);
});

test("where its turn cannot be stopped it is closed all the same, and nobody tells that as news", async ({
	page,
}) => {
	await begins(page, "Work");
	await expect(turns(page)).toContainText("Running");
	await does(page, (sessions) =>
		sessions.of("session-1").breaks("interruptSession", {
			status: 500,
			code: null,
			detail: "The runtime does not answer",
			record: null,
		}),
	);
	await newSession(page);
	await row(page, /^Work/).click({ button: "right" });
	await entry(page, "Stop and close session").click();
	await expect(notices(page)).toHaveText("“Work” is closed.");
	expect(await closed(page)).toEqual(["session-1"]);
	await expect(row(page, /^Work/)).toContainText("now");
	await row(page, /^Work/).click();
	await expect(line(page)).toHaveText(/^Closed · /);
	await expect(turns(page)).toContainText("Interrupted");
	// What could not be done is over with it.
	await expect(page.locator("[data-slot=composer]")).not.toContainText(
		"could not stop",
	);
});

test("a notice says it where the line in the conversation is not on the screen", async ({
	page,
}) => {
	await begins(page);
	await row(page, /^Fold rna-7/).focus();
	// With the panel closed.
	await page.getByRole("button", { name: /^Agent/, pressed: true }).click();
	await expect(line(page)).toBeHidden();
	await row(page, /^Fold rna-7/).click({ button: "right" });
	await entry(page, "Close session").click();
	await expect(notices(page)).toHaveText("“Fold rna-7” is closed.");
});

test("so it does where the conversation is scrolled up, which has something new then", async ({
	page,
}) => {
	await begins(page);
	for (let i = 1; i < 9; i++) {
		await expect(turns(page).last()).toContainText("Done");
		await say(page, `And at ${20 + i} °C?`);
		await expect(turns(page)).toHaveCount(i + 1);
	}
	await expect(turns(page).last()).toContainText("Done");
	await turns(page).last().hover();
	await page.mouse.wheel(0, -3000);
	await expect(turns(page).first()).toBeInViewport();
	const latest = page.locator("[data-slot=latest]");
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(notices(page)).toHaveText("“Fold rna-7” is closed.");
	await expect(latest).toHaveText("New");
	await latest.click();
	await expect(line(page)).toBeInViewport();
});

test("the line of the one in the panel says nothing of another one", async ({
	page,
}) => {
	await begins(page);
	await newSession(page);
	await say(page, "Is this stem conserved?");
	await expect(rows(page)).toHaveCount(2);
	await head(page).click();
	await entry(page, "Close session").click();
	await expect(line(page)).toHaveText(/^Closed · /);
	await row(page, /^Fold rna-7/).click({ button: "right" });
	await entry(page, "Close session").click();
	await expect(notices(page)).toHaveText("“Fold rna-7” is closed.");
});

for (const isListed of [true, false])
	test(`where only the answer was lost it is closed (${isListed ? "the list says so" : "the window has heard of it"})`, async ({
		page,
	}) => {
		await begins(page);
		await page.evaluate((isListed) => {
			const { sessions } = window.shellDev ?? {};
			sessions?.breaks("closeSession", undefined, true);
			if (!isListed)
				for (let i = 0; i < 3; i++) sessions?.breaks("listSessions");
		}, isListed);
		await head(page).click();
		await entry(page, "Close session").click();
		await expect(line(page)).toHaveText(/^Closed · /);
		expect(await closed(page)).toHaveLength(1);
	});

for (const [code, status] of [
	["session_closed", 409],
	["unknown_session", 404],
] as const)
	test(`one that the service does not hold any more is closed (${code})`, async ({
		page,
	}) => {
		await begins(page);
		await page.evaluate(
			([code, status]) =>
				window.shellDev?.sessions.breaks("closeSession", {
					status,
					code,
					detail: "It is not there.",
					record: null,
				}),
			[code, status] as const,
		);
		await head(page).click();
		await entry(page, "Close session").click();
		await expect(line(page)).toContainText("Closed");
	});

test("one of the list that this window has not opened is closed from its row", async ({
	page,
}) => {
	await open(page, { has: 3 });
	await row(page, /^Fold rna-7/).click({ button: "right" });
	await entry(page, "Close session").click();
	await expect(notices(page)).toContainText(/“Fold rna-7.*” is closed\./);
	expect(await closed(page)).toHaveLength(1);
	await row(page, /^Fold rna-7/).click({ button: "right" });
	await expect(page.getByRole("menuitem")).toHaveText([/^Rename/]);
});
