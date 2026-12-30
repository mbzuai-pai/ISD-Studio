// A message of which nobody knows whether it arrived, and its words back in the box (docs/design/workspace-interaction.md, section 2,
// "A message goes once"). Sent again as the same message it counts once, and Studio says so only for as long as that is true.
import { expect, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";
import {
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

const MAY =
	"The agent may have this message already: Studio got no answer when it was sent.";
const AGAIN = "Send it again unchanged: the agent gets it once.";
const ONCE = `${MAY} ${AGAIN}`;
const TWICE = "If you send it again, the agent may do the work twice.";

const got = (page: Page) =>
	page.evaluate(() => window.shellDev?.service.got ?? []);
/** The IDs of the messages that the service was sent, each once. */
const ids = async (page: Page) => [
	...new Set(
		(await asked(page))
			.filter(({ route }) => route === "sendMessage")
			.map(({ rest }) => (rest[0] as { message_id: string }).message_id),
	),
];
/** It is sent, and no try is answered. `arrives`: the service has it all the same, and that is not told. */
async function doubts(page: Page, text: string, arrives = false) {
	if (arrives)
		await does(page, (service) => {
			service.tells(false);
			for (const _ of "123") service.breaks("sendMessage", undefined, true);
		});
	else
		await does(page, (service) => {
			for (const _ of "123") service.breaks("sendMessage");
		});
	await say(page, text);
}
/** Its words are back in the box, and it counts once if it is sent again. */
async function inDoubt(page: Page, text = "Hello", arrives = false) {
	await doubts(page, text, arrives);
	await expect(composer(page)).toContainText(ONCE, { timeout: 9000 });
	await expect(field(page)).toHaveText(text);
	await expect(composer(page)).not.toContainText(TWICE);
}
const isTwice = async (page: Page) => {
	await expect(composer(page)).toContainText(TWICE, { timeout: 9000 });
	await expect(composer(page)).not.toContainText(AGAIN);
};

test.describe("sent again unchanged, it counts once", () => {
	test("where it had not arrived", async ({ page }) => {
		await open(page);
		const heard = await hears(page);
		await inDoubt(page);
		expect((await heard()).filter((line) => line === ONCE)).toHaveLength(1);
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await expect(field(page)).toHaveText("");
		await expect(composer(page)).not.toContainText("may have this message");
		expect(await got(page)).toEqual(["Hello"]);
		expect(await ids(page)).toHaveLength(1);
	});

	test("where it had arrived, which this window was not told, and nothing is said of what is written since", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page, "Hello", true);
		const heard = await hears(page);
		await field(page).press("Enter");
		await field(page).pressSequentially("Next");
		await page.waitForTimeout(300);
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toHaveCount(1);
		await expect(turns(page)).toContainText("You wrote: Hello");
		await page.waitForTimeout(500);
		await expect(turns(page)).toHaveCount(1);
		await expect(field(page)).toHaveText("Next");
		await expect(composer(page)).not.toContainText("this message");
		expect((await heard()).join()).not.toContain("has this message already");
		expect(await got(page)).toEqual(["Hello"]);
		expect(await ids(page)).toHaveLength(1);
	});

	test("and the same words, written anew while it is on its way, stay in the box", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page, "Hello", true);
		await field(page).press("Enter");
		await field(page).pressSequentially("Hello");
		await page.waitForTimeout(300);
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toContainText("You wrote: Hello");
		await page.waitForTimeout(500);
		await expect(field(page)).toHaveText("Hello");
		await field(page).press("Enter");
		await expect(turns(page)).toHaveCount(2);
	});

	test("also with Retry of a turn that had the same words, and nothing is said of a doubt that is over", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Fail it");
		await expect(turns(page)).toContainText("Failed");
		await inDoubt(page, "Fail it");
		const heard = await hears(page);
		await turns(page).getByRole("button", { name: "Retry" }).click();
		await expect(turns(page)).toHaveCount(2);
		await expect(field(page)).toHaveText("");
		await page.waitForTimeout(300);
		expect((await heard()).join()).not.toContain("this message already");
		expect(await got(page)).toEqual(["Fail it", "Fail it"]);
	});

	test("however often nobody answers, and its words stand there once", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page);
		await does(page, (service) => {
			for (const _ of "123") service.breaks("sendMessage");
		});
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("");
		await expect(composer(page)).toContainText(ONCE, { timeout: 9000 });
		await expect(field(page)).toHaveText("Hello");
		expect((await composer(page).textContent())?.split(MAY)).toHaveLength(2);
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Hello");
		expect(await got(page)).toEqual(["Hello"]);
		expect(await ids(page)).toHaveLength(1);
	});

	test("with Retry, which leaves nothing of it in the box", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Fail now");
		const retry = turns(page).last().getByRole("button", { name: "Retry" });
		await does(page, (service) => {
			for (const _ of "123") service.breaks("sendMessage");
		});
		await retry.click();
		await expect(composer(page)).toContainText(ONCE, { timeout: 9000 });
		await expect(field(page)).toHaveText("Fail now");
		await does(page, (service) => {
			for (const _ of "123") service.breaks("sendMessage");
		});
		await retry.click();
		// Its words are there already, and are not added to them.
		await page.waitForTimeout(3500);
		await expect(field(page)).toHaveText("Fail now");
		await expect(composer(page)).toContainText(ONCE);
		await retry.click();
		await expect(turns(page)).toHaveCount(2);
		await expect(field(page)).toHaveText("");
		await expect(composer(page)).not.toContainText("may have this message");
		expect(await got(page)).toEqual(["Fail now", "Fail now"]);
		expect(await ids(page)).toHaveLength(2);
	});

	test("where it answers a question, also after an answer that ended nothing", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page, "Blue");
		await does(page, (service) => {
			void service.routes.sendMessage("session-1", {
				message_id: "elsewhere",
				text: "Whisper which colour",
			});
		});
		await expect(card(page)).toContainText("Which colour?");
		await page.waitForTimeout(1100);
		await does(page, (service) =>
			service.breaks("replyToRequest", {
				status: 409,
				code: "refused",
				detail: "The runtime did not take it.",
				record: null,
			}),
		);
		// It was written before the question was there.
		await field(page).press("Enter");
		await expect(composer(page)).toContainText("Send again to answer it");
		await expect(composer(page)).toContainText(ONCE);
		await page.waitForTimeout(1100);
		await field(page).press("Enter");
		await expect(composer(page)).toContainText(
			`Not sent again: your answer did not end the turn. ${ONCE}`,
		);
		await expect(field(page)).toHaveText("Blue");
		await page.waitForTimeout(1100);
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Blue");
		await expect(field(page)).toHaveText("");
		expect(await got(page)).toEqual(["Whisper which colour", "Blue"]);
		expect((await ids(page)).filter((id) => id !== "elsewhere")).toHaveLength(
			1,
		);
	});
});

test("the reason why it did not go is over once the answer turns out to have ended the turn", async ({
	page,
}) => {
	await open(page);
	await inDoubt(page, "Blue");
	await does(page, (service) => {
		void service.routes.sendMessage("session-1", {
			message_id: "elsewhere",
			text: "Whisper which colour",
		});
	});
	await expect(card(page)).toContainText("Which colour?");
	await page.waitForTimeout(1100);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText("Send again to answer it");
	await does(page, (service) => {
		service.tells(false);
		for (const _ of "123") service.breaks("replyToRequest", undefined, true);
	});
	await page.waitForTimeout(1100);
	await field(page).press("Enter");
	const why = "whether your answer ended the turn";
	await expect(composer(page)).toContainText(why, { timeout: 9000 });
	await expect(composer(page)).toContainText(ONCE);
	const heard = await hears(page);
	await does(page, (service) => service.tells(true));
	await expect(composer(page)).not.toContainText(why);
	await expect(composer(page)).toContainText(ONCE);
	expect((await heard()).filter((line) => line === ONCE)).toHaveLength(1);
	await field(page).press("Enter");
	await expect(turns(page).last()).toContainText("You wrote: Blue");
	expect(await got(page)).toEqual(["Whisper which colour", "Blue"]);
});

test.describe("that it counts once is not said", () => {
	test("where the person has changed it, until that is undone", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page);
		await field(page).press("End");
		await field(page).pressSequentially(" there");
		await isTwice(page);
		for (const _ of " there") await field(page).press("Backspace");
		await expect(composer(page)).toContainText(ONCE);
		await field(page).pressSequentially(" there");
		await isTwice(page);
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Hello there");
		expect(await ids(page)).toHaveLength(2);
	});

	test("where words are in it that went before as another message", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page);
		await does(page, (service) => {
			for (const _ of "123") service.breaks("sendMessage");
		});
		await field(page).press("End");
		await field(page).pressSequentially(" there");
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("");
		// This one would count once, and "Hello" may be there besides.
		await isTwice(page);
		await expect(field(page)).toHaveText("Hello there");
		expect((await composer(page).textContent())?.split(MAY)).toHaveLength(2);
	});

	test("where the record had its words, and says that they may have gone before", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (service) => service.findsUnchecked("Plot it"));
		await page.getByRole("button", { name: "Put in the message box" }).click();
		await expect(field(page)).toHaveText("Plot it");
		await does(page, (service) => {
			for (const _ of "123") service.breaks("sendMessage");
		});
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("");
		await isTwice(page);
		await expect(field(page)).toHaveText("Plot it");
	});

	test("where something else stands there with it", async ({ page }) => {
		await open(page);
		const heard = await hears(page);
		await doubts(page, "Hello");
		await field(page).fill("And this");
		await isTwice(page);
		await expect(field(page)).toHaveText("Hello\nAnd this");
		// Whoever listens hears what is so with that in the box.
		expect((await heard()).join()).not.toContain(AGAIN);
		await field(page).press("Enter");
		await expect(turns(page)).toHaveCount(1);
		expect(await ids(page)).toHaveLength(2);
	});

	for (const [what, happens] of [
		["the service has started again", (s) => s.restart()],
		["the session has been closed", (s) => s.end()],
	] as [string, Parameters<typeof does>[1]][])
		test(`where ${what} since, and whoever listens hears it`, async ({
			page,
		}) => {
			await open(page);
			await inDoubt(page);
			const heard = await hears(page);
			await does(page, happens);
			await isTwice(page);
			await expect(field(page)).toHaveText("Hello");
			// It is closed once more: that is no news of this message.
			await does(page, (service) => {
				service.resume();
				service.end();
			});
			await page.waitForTimeout(500);
			expect(
				(await heard()).filter((line) => line === `${MAY} ${TWICE}`),
			).toHaveLength(1);
			await field(page).press("Enter");
			await expect(turns(page)).toContainText("You wrote: Hello");
			// A service that knows it all the same does not give it to the agent twice.
			expect(await ids(page)).toHaveLength(1);
		});

	test("where the session was closed since, and it had arrived: then it does not go twice", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page, "Hello", true);
		await does(page, (service) => service.end());
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toContainText("You wrote: Hello");
		await expect(field(page)).toHaveText("");
		expect(await got(page)).toEqual(["Hello"]);
	});

	for (const [what, happens, line] of [
		[
			"nobody answers",
			(s) => {
				for (const _ of "123") s.breaks("sendMessage");
			},
			`${MAY} ${TWICE}`,
		],
		[
			"it is refused",
			(s) =>
				s.breaks("sendMessage", {
					status: 409,
					code: "refused",
					detail: "Codex is not signed in.",
					record: null,
				}),
			`Not sent again: Codex is not signed in. ${MAY} ${TWICE}`,
		],
	] as [string, Parameters<typeof does>[1], string][])
		test(`where the service has started again since, and ${what} when it is sent again: it does not know what went before`, async ({
			page,
		}) => {
			await open(page);
			await inDoubt(page);
			await does(page, (service) => service.restart());
			await isTwice(page);
			await does(page, happens);
			await field(page).press("Enter");
			await expect(field(page)).toHaveText("");
			await expect(composer(page)).toContainText(line, { timeout: 9000 });
			await isTwice(page);
			await expect(field(page)).toHaveText("Hello");
		});

	test("where another window has the session opened again after that, and nobody answers when it is sent again", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page);
		await does(page, (service) => {
			service.restart();
			service.resume();
		});
		await isTwice(page);
		await page.waitForTimeout(300);
		await does(page, (service) => {
			for (const _ of "123") service.breaks("sendMessage");
		});
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("");
		// This service has forgotten nothing of the second time, and does not know the first.
		await isTwice(page);
		await expect(field(page)).toHaveText("Hello");
	});

	test("where the service has started again while its words were not in the box", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page);
		await field(page).press("ControlOrMeta+a");
		await field(page).press("ControlOrMeta+x");
		await expect(field(page)).toHaveText("");
		await does(page, (service) => service.restart());
		await page.waitForTimeout(500);
		await field(page).press("ControlOrMeta+v");
		await expect(field(page)).toHaveText("Hello");
		await isTwice(page);
	});

	test("where the session is closed, and this window finds that out by sending it", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page, "Hello", true);
		await does(page, (service) => {
			service.tells(false);
			service.end();
		});
		await field(page).press("Enter");
		// It is not opened again for a message that the agent may have: that is the person's to say.
		await isTwice(page);
		await expect(field(page)).toHaveText("Hello");
		expect(await page.evaluate(() => window.shellDev?.service.state)).toBe(
			"closed",
		);
		// Whoever sends it all the same has read that. The service knows it, and the agent does not get it twice.
		await field(page).press("Enter");
		await page.waitForTimeout(300);
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toContainText("You wrote: Hello");
		await expect(field(page)).toHaveText("");
		expect(await got(page)).toEqual(["Hello"]);
		expect(await ids(page)).toHaveLength(1);
	});

	test("where the service stops while it sends it, and knows no more when it is there again", async ({
		page,
	}) => {
		await open(page);
		await does(page, (service) => service.diesSending());
		await say(page, "Start the long job");
		await isTwice(page);
		await expect(field(page)).toHaveText("Start the long job");
		// All tries have gone by then, and the service is there again.
		await page.waitForTimeout(1500);
		await isTwice(page);
		expect(await got(page)).toEqual(["Start the long job"]);
		// The person decides, and then it goes.
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Start the long job");
		expect(await got(page)).toHaveLength(2);
	});

	for (const how of ["Retry of another message", "another message"])
		test(`where the service has started again unheard, and ${how} has opened the session since`, async ({
			page,
		}) => {
			await open(page);
			await say(page, "Fail it");
			await expect(turns(page)).toContainText("Failed");
			await does(page, (service) => {
				const { sendMessage } = service.routes;
				let tries = 0;
				Object.assign(service.routes, {
					sendMessage: async (_: string, { text }: { text: string }) => {
						// The runtime has it, and the service dies before it has recorded that.
						if (++tries === 1) {
							service.got.push(text);
							service.isThere(false);
							service.restart();
						}
						if (tries === 3) Object.assign(service.routes, { sendMessage });
						const [code, record] = [null, null];
						throw { status: null, code, detail: "No answer.", record };
					},
				});
			});
			await say(page, "Plot it");
			await expect(composer(page)).toContainText(ONCE, { timeout: 9000 });
			await does(page, (service) => {
				service.pauses = 9000;
				service.isThere(true);
			});
			if (how === "another message") {
				await page.keyboard.press("ControlOrMeta+a");
				await page.keyboard.press("ControlOrMeta+x");
				await say(page, "Fit it");
				await expect(turns(page).last()).toContainText("You wrote: Fit it");
				await page.keyboard.press("ControlOrMeta+v");
			} else await turns(page).getByRole("button", { name: "Retry" }).click();
			// Until that one has gone, no other goes.
			await expect(turns(page).last()).toContainText(/Done|Failed/);
			await expect(turns(page)).toHaveCount(2);
			await page.waitForTimeout(300);
			await expect(field(page)).toHaveValue("Plot it");
			await isTwice(page);
			await field(page).press("Enter");
			// The person was told that it can count twice, and wants it to go.
			await expect
				.poll(async () => (await got(page)).filter((one) => one === "Plot it"))
				.toHaveLength(2);
		});

	test("where another window has the session opened again before the next try", async ({
		page,
	}) => {
		await open(page);
		await does(page, (service) => {
			service.diesSending();
			const { sendMessage } = service.routes;
			Object.assign(service.routes, {
				sendMessage: (...asked: Parameters<typeof sendMessage>) => {
					Object.assign(service.routes, { sendMessage });
					window.setTimeout(() => service.resume(), 300);
					return sendMessage(...asked);
				},
			});
		});
		await say(page, "Start the long job");
		await isTwice(page);
		await page.waitForTimeout(1500);
		expect(await got(page)).toEqual(["Start the long job"]);
	});

	test("where the service stopped as it sent it, which is announced once, though the record says it later as well", async ({
		page,
	}) => {
		await open(page);
		const heard = await hears(page);
		await does(page, (service) => {
			service.tells(false);
			service.diesSending();
		});
		await say(page, "Start the long job");
		await isTwice(page);
		await does(page, (service) => service.resume());
		await does(page, (service) => service.tells(true));
		await page.waitForTimeout(500);
		await isTwice(page);
		expect(
			(await heard()).filter((line) => line.includes("may have this message")),
		).toHaveLength(1);
	});

	test("where this window has heard neither that the service stopped nor that another window has opened the session since", async ({
		page,
	}) => {
		await open(page);
		await does(page, (service) => {
			service.tells(false);
			service.diesSending();
			const { sendMessage } = service.routes;
			Object.assign(service.routes, {
				sendMessage: (...asked: Parameters<typeof sendMessage>) => {
					Object.assign(service.routes, { sendMessage });
					window.setTimeout(() => service.resume(), 100);
					return sendMessage(...asked);
				},
			});
		});
		await say(page, "Start the long job");
		// It was noted before the runtime got it: under its ID it does not go again, whoever asks.
		await isTwice(page);
		await page.waitForTimeout(1500);
		expect(await got(page)).toEqual(["Start the long job"]);
		await does(page, (service) => service.tells(true));
		await page.waitForTimeout(300);
		await isTwice(page);
		await expect(field(page)).toHaveText("Start the long job");
		expect(await got(page)).toHaveLength(1);
		// The person decides, and then it goes.
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Start the long job");
		expect(await got(page)).toHaveLength(2);
	});

	test("where the service starts again while the turn ends that it waits for", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page, "Blue");
		await does(page, (service) => {
			service.stopsLate = true;
			void service.routes.sendMessage("session-1", {
				message_id: "elsewhere",
				text: "Whisper which colour",
			});
		});
		await expect(card(page)).toContainText("Which colour?");
		await page.waitForTimeout(1100);
		await field(page).press("Enter");
		await expect(composer(page)).toContainText("Send again to answer it");
		await page.waitForTimeout(1100);
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("");
		await does(page, (service) => service.restart());
		// Nobody has been told that, so nobody can have wanted it.
		await isTwice(page);
		await expect(field(page)).toHaveText("Blue");
		await does(page, (service) => service.stops());
		await page.waitForTimeout(500);
		expect(await got(page)).toEqual(["Whisper which colour"]);
		expect((await asked(page)).map(({ route }) => route)).not.toContain(
			"resumeSession",
		);
	});

	for (const [how, isTold] of [
		["", true],
		[", and only the answer says so", false],
	] as const)
		test(`where the service itself does not know whether the agent has it${how}`, async ({
			page,
		}) => {
			await open(page);
			if (!isTold) await does(page, (service) => service.tells(false));
			await does(page, (service) => service.losesMessage());
			await say(page, "Hello");
			await isTwice(page);
			await expect(composer(page)).toContainText(
				"sending it failed, and Studio does not know how far it got.",
			);
			await does(page, (service) => service.tells(true));
			await isTwice(page);
			await expect(field(page)).toHaveText("Hello");
			await field(page).press("Enter");
			await expect(turns(page)).toContainText("You wrote: Hello");
			expect(await ids(page)).toHaveLength(2);
		});

	for (const isClosed of [false, true])
		test(`where the service tells late that it does not know that${isClosed ? ", and that the session is closed" : ""}`, async ({
			page,
		}) => {
			await open(page);
			// The answers that say so are lost as well.
			await does(page, (service) => {
				service.tells(false);
				service.losesMessage();
				const { sendMessage } = service.routes;
				Object.assign(service.routes, {
					sendMessage: async (...asked: Parameters<typeof sendMessage>) => {
						await sendMessage(...asked).catch(() => undefined);
						throw { status: null, code: null, detail: "", record: null };
					},
				});
				window.setTimeout(
					() => Object.assign(service.routes, { sendMessage }),
					3000,
				);
			});
			await say(page, "Hello");
			await expect(composer(page)).toContainText(ONCE, { timeout: 9000 });
			const heard = await hears(page);
			if (isClosed) await does(page, (service) => service.end());
			await does(page, (service) => service.tells(true));
			await isTwice(page);
			await page.waitForTimeout(300);
			expect(
				(await heard()).filter((line) => line.includes(TWICE)),
			).toHaveLength(1);
			await expect(field(page)).toHaveText("Hello");
			await field(page).press("Enter");
			await expect(turns(page)).toContainText("You wrote: Hello");
			expect(await ids(page)).toHaveLength(2);
		});

	test("where it has gone since, and a paste brings its words back", async ({
		page,
	}) => {
		test.setTimeout(45_000);
		await open(page);
		await inDoubt(page, "Something else");
		await field(page).press("ControlOrMeta+a");
		await field(page).press("Backspace");
		await inDoubt(page);
		await field(page).press("ControlOrMeta+a");
		await field(page).press("ControlOrMeta+c");
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await expect(field(page)).toHaveText("");
		await field(page).press("ControlOrMeta+v");
		await expect(field(page)).toHaveText("Hello");
		await isTwice(page);
		await field(page).press("Enter");
		await expect(turns(page)).toHaveCount(2);
		expect(await got(page)).toEqual(["Hello", "Hello"]);
	});

	test("where it is known to be there, and its words were changed and changed back", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page, "Hello", true);
		await field(page).press("End");
		await field(page).pressSequentially("!");
		await does(page, (service) => service.tells(true));
		await expect(composer(page)).toContainText(
			"The agent has this message already, as you sent it.",
		);
		await field(page).press("Backspace");
		await expect(composer(page)).toContainText(TWICE);
		await field(page).press("Enter");
		await expect(turns(page)).toHaveCount(2);
		expect(await got(page)).toEqual(["Hello", "Hello"]);
	});
});

test.describe("one that was held and given back, which this window was not told, and that is sent again", () => {
	const again = async (page: Page) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await inDoubt(page, "Plot it", true);
		// Somebody else stops the turn.
		await does(page, (service) => {
			void service.routes.interruptSession("session-1");
		});
		await page.waitForTimeout(200);
	};
	const isThereOnce = async (page: Page) => {
		await expect(turns(page)).toHaveCount(2);
		await expect(turns(page).last()).toContainText("You wrote: Plot it");
		await page.waitForTimeout(300);
		await expect(field(page)).toHaveText("");
		await expect(composer(page)).not.toContainText("Not sent");
		expect(await got(page)).toEqual(["Work", "Plot it"]);
	};

	test("does not come back once it has gone", async ({ page }) => {
		await again(page);
		await field(page).press("Enter");
		await page.waitForTimeout(300);
		await does(page, (service) => service.tells(true));
		await isThereOnce(page);
	});

	test("does not come back while it is on its way", async ({ page }) => {
		await again(page);
		await does(page, (service) => service.waits(true));
		await field(page).press("Enter");
		await does(page, (service) => service.tells(true));
		await page.waitForTimeout(500);
		await expect(field(page)).toHaveText("");
		await expect(composer(page)).not.toContainText("Not sent");
		await does(page, (service) => service.waits(false));
		await isThereOnce(page);
	});

	test("does not come back where its second answer was lost as well", async ({
		page,
	}) => {
		await again(page);
		await does(page, (service) => {
			for (const _ of "123") service.breaks("sendMessage", undefined, true);
		});
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("");
		await expect(composer(page)).toContainText(ONCE, { timeout: 9000 });
		await does(page, (service) => service.tells(true));
		await isThereOnce(page);
	});

	test("comes back with what was held before it, and that the agent has a part of that is said", async ({
		page,
	}) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await say(page, "Load it");
		await expect(held(page)).toContainText("Load it");
		await inDoubt(page, "Plot it", true);
		await does(page, (service) => {
			void service.routes.interruptSession("session-1");
		});
		await page.waitForTimeout(200);
		await field(page).press("Enter");
		await page.waitForTimeout(300);
		await does(page, (service) => service.tells(true));
		await expect(turns(page)).toHaveCount(2);
		await expect(turns(page).last()).toContainText("You wrote: Plot it");
		await expect(field(page)).toHaveValue("Load it");
		await expect(composer(page)).toContainText(
			"Not sent: the turn was stopped",
		);
		await expect(composer(page)).not.toContainText("already");
	});

	test("comes back whole where another window has sent its own part of it again, and that is said", async ({
		page,
	}) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await say(page, "Load it");
		await expect(held(page)).toContainText("Load it");
		await does(page, async (service) => {
			const [id, message_id] = ["session-1", "elsewhere"];
			const sends = () =>
				service.routes.sendMessage(id, { message_id, text: "Plot it" });
			await sends();
			service.tells(false);
			await service.routes.interruptSession(id);
			await new Promise((go) => setTimeout(go, 200));
			await sends();
			service.tells(true);
		});
		await expect(field(page)).toHaveValue("Load it\n\nPlot it");
		await expect(composer(page)).toContainText(
			"The agent has this message already",
		);
		await expect(composer(page)).not.toContainText("Not sent");
	});

	test("leaves what was held before it to come back alone while it is on its way", async ({
		page,
	}) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await say(page, "Load it");
		await expect(held(page)).toContainText("Load it");
		await inDoubt(page, "Plot it", true);
		await does(page, (service) => {
			void service.routes.interruptSession("session-1");
		});
		await page.waitForTimeout(200);
		await does(page, (service) => service.waits(true));
		await field(page).press("Enter");
		await does(page, (service) => service.tells(true));
		await expect(field(page)).toHaveValue("Load it");
		await expect(composer(page)).toContainText(
			"Not sent: the turn was stopped",
		);
		await does(page, (service) => service.waits(false));
		await expect(turns(page).last()).toContainText("You wrote: Plot it");
		await expect(field(page)).toHaveValue("Load it");
		expect(await got(page)).toEqual(["Work", "Plot it"]);
	});

	test("is in doubt still where only its first return is told", async ({
		page,
	}) => {
		await again(page);
		await does(page, (service) => {
			for (const _ of "123") service.breaks("sendMessage", undefined, true);
			service.waits(true);
		});
		await field(page).press("Enter");
		await does(page, (service) => {
			service.tells(true);
			service.tells(false);
			service.waits(false);
		});
		await expect(composer(page)).toContainText(ONCE, { timeout: 9000 });
		await expect(composer(page)).not.toContainText("the turn was stopped");
		// Something else is told of the session, and nothing of this.
		await composer(page)
			.getByRole("button", { name: /^Limits/ })
			.click();
		await page.getByRole("menuitemradio", { name: /^Read only/ }).click();
		await page.waitForTimeout(500);
		await expect(composer(page)).toContainText(ONCE);
		await does(page, (service) => service.tells(true));
		await isThereOnce(page);
	});

	test("comes back where it does not go this time either", async ({ page }) => {
		await again(page);
		await does(page, (service) => {
			service.waits(true);
			service.breaks("sendMessage", {
				status: 409,
				code: "refused",
				detail: "Codex is not signed in.",
				record: null,
			});
		});
		await field(page).press("Enter");
		await does(page, (service) => service.tells(true));
		await page.waitForTimeout(300);
		await does(page, (service) => service.waits(false));
		await expect(composer(page)).toContainText(
			"Not sent: Codex is not signed in.",
		);
		await expect(field(page)).toHaveText("Plot it");
		await expect(composer(page)).not.toContainText("may have this message");
	});
});

test.describe("the words of a message stand in the box once", () => {
	/** Nobody told this window that the message is held. */
	const isHeldUnheard = async (page: Page, before?: string) => {
		await open(page, "none");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		if (before) {
			await say(page, before);
			await expect(held(page)).toContainText(before);
		}
		await inDoubt(page, "Plot it", true);
	};

	for (const [what, left] of [
		["", ""],
		[", and what is written since stays with it", "Then save it"],
	])
		test(`where it comes back with one that was held before it${what}`, async ({
			page,
		}) => {
			await isHeldUnheard(page, "Load it");
			if (left) {
				await field(page).press("End");
				await field(page).press("Shift+Enter");
				await field(page).pressSequentially(left);
			}
			await does(page, (service) => {
				void service.routes.interruptSession("session-1");
			});
			await page.waitForTimeout(200);
			await does(page, (service) => service.tells(true));
			await expect(composer(page)).toContainText(
				"Not sent: the turn was stopped",
			);
			await expect(composer(page)).not.toContainText("may have this message");
			await expect(field(page)).toHaveValue(
				`Load it\n\nPlot it${left && `\n${left}`}`,
			);
		});

	test("where it was changed and changed back, and is taken back then", async ({
		page,
	}) => {
		await isHeldUnheard(page);
		await field(page).press("End");
		await field(page).pressSequentially(" now");
		await does(page, (service) => service.tells(true));
		await expect(held(page)).toContainText("Plot it");
		for (const _ of " now") await field(page).press("Backspace");
		await expect(composer(page)).toContainText(
			"Studio holds this message already",
		);
		await held(page).getByRole("button", { name: "Edit" }).click();
		await expect(held(page)).toHaveCount(0);
		await expect(field(page)).toHaveText("Plot it");
		await expect(composer(page)).not.toContainText("already");
	});
});

test("a message that waits for the turn to end is not sent once more where the try before has brought it, and the next one goes", async ({
	page,
}) => {
	await open(page);
	await inDoubt(page, "Blue");
	await does(page, (service) => {
		void service.routes.sendMessage("session-1", {
			message_id: "another",
			text: "Whisper which colour",
		});
	});
	await expect(card(page)).toBeVisible();
	await does(page, (service) => {
		service.stopsLate = true;
	});
	await page.waitForTimeout(1100);
	// It was written before the question was there.
	await field(page).press("Enter");
	await expect(composer(page)).toContainText("Send again to answer it");
	await page.waitForTimeout(1100);
	await field(page).press("Enter");
	await expect(field(page)).toHaveValue("");
	const [id] = await ids(page);
	await page.evaluate((id) => {
		void window.shellDev?.service.routes.sendMessage("session-1", {
			message_id: id,
			text: "Blue",
		});
	}, id);
	await does(page, (service) => service.stops());
	await expect(turns(page).last()).toContainText("Stopped by you", {
		timeout: 9000,
	});
	await page.waitForTimeout(300);
	await say(page, "Next");
	await expect(turns(page).last()).toContainText("You wrote: Next");
	expect((await got(page)).filter((one) => one === "Blue")).toHaveLength(1);
});

test.describe("why it did not go when it was sent again is said", () => {
	test("and nobody is asked to send one again that may be there", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page, "Hello", true);
		await does(page, (service) => {
			// It is told, and then nothing more is.
			service.tells(false);
			service.end();
			service.resume();
			void service.routes
				.configureSession("session-1", { preset: "read-only" })
				.then(() => service.end());
		});
		await page.waitForTimeout(300);
		await field(page).press("Enter");
		await isTwice(page);
		await field(page).press("Enter");
		await expect(composer(page)).toContainText(
			"Not sent again: this session was changed elsewhere, from Ask first to Read only. The agent may have",
			{ timeout: 9000 },
		);
		await isTwice(page);
		await expect(composer(page)).not.toContainText("if that is right");
	});

	test("where nobody looked whether it is there: then it is in doubt as before", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page, "Hello", true);
		await does(page, (service) =>
			service.breaks("sendMessage", {
				status: 401,
				code: null,
				detail: "The local runtime refused this window.",
				record: null,
			}),
		);
		await field(page).press("Enter");
		await expect(composer(page)).toContainText(
			`Not sent again: The local runtime refused this window. ${ONCE}`,
			{ timeout: 9000 },
		);
		await field(page).press("Enter");
		await page.waitForTimeout(300);
		await does(page, (service) => service.tells(true));
		await expect(field(page)).toHaveText("");
		expect(await got(page)).toEqual(["Hello"]);
	});

	test("where the service refuses it: then it had not arrived, and nothing is in doubt any more", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page);
		await does(page, (service) => {
			service.tells(false);
			void service.routes.configureSession("session-1", {
				preset: "read-only",
			});
		});
		await field(page).press("Enter");
		await page.waitForTimeout(300);
		await does(page, (service) => service.tells(true));
		await expect(composer(page)).toContainText(
			"Not sent: this session was changed elsewhere, from Ask first to Read only. Send it again if that is right.",
			{ timeout: 9000 },
		);
		await expect(field(page)).toHaveText("Hello");
		await expect(composer(page)).not.toContainText("may have this message");
		expect(await got(page)).toEqual([]);
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Hello");
	});

	test("also where nobody answered the tries before that", async ({ page }) => {
		await open(page);
		await does(page, (service) => {
			service.tells(false);
			for (const _ of "12") service.breaks("sendMessage");
			void service.routes.configureSession("session-1", {
				preset: "read-only",
			});
		});
		await say(page, "Hello");
		await expect
			.poll(
				async () =>
					(await asked(page)).filter(({ route }) => route === "sendMessage")
						.length,
				{ timeout: 9000 },
			)
			.toBe(3);
		await does(page, (service) => service.tells(true));
		await expect(composer(page)).toContainText(
			"Not sent: this session was changed elsewhere, from Ask first to Read only. Send it again if that is right.",
			{ timeout: 9000 },
		);
		await expect(composer(page)).not.toContainText("may have this message");
		await expect(field(page)).toHaveText("Hello");
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Hello");
		expect(await got(page)).toEqual(["Hello"]);
	});

	test("where it was not even sent: then it is in doubt as before", async ({
		page,
	}) => {
		await open(page);
		await inDoubt(page);
		// What is chosen is still on its way when the message is sent.
		await does(page, (service) => {
			service.breaks("configureSession", {
				status: 502,
				code: "refused",
				detail: "The runtime did not answer.",
				record: null,
			});
			service.waits(true);
		});
		await composer(page)
			.getByRole("button", { name: /^Limits/ })
			.click();
		await page.getByRole("menuitemradio", { name: /^Read only/ }).click();
		await field(page).press("Enter");
		await does(page, (service) => service.waits(false));
		await expect(composer(page)).toContainText(
			`Not sent again: Read only could not be set. The runtime did not answer. ${ONCE}`,
			{ timeout: 9000 },
		);
		await expect(field(page)).toHaveText("Hello");
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Hello");
		expect(await got(page)).toEqual(["Hello"]);
		expect(await ids(page)).toHaveLength(1);
	});

	test("beside what other words in it may have done", async ({ page }) => {
		await open(page);
		await inDoubt(page);
		await field(page).press("End");
		await field(page).pressSequentially(" there");
		await does(page, (service) =>
			service.breaks("sendMessage", {
				status: 409,
				code: "refused",
				detail: "The runtime is busy.",
				record: null,
			}),
		);
		await field(page).press("Enter");
		await expect(composer(page)).toContainText(
			`Not sent again: The runtime is busy. ${MAY} ${TWICE}`,
		);
		await expect(field(page)).toHaveText("Hello there");
	});
});

test.describe("what the person has stopped or taken back while Studio still tries is not sent after that", () => {
	const button = (page: Page, name: string) =>
		panel(page).getByRole("button", { name, exact: true });
	/** The first try of it has no answer, and the next one comes in a moment. */
	const tries = async (page: Page, arrives: boolean, work = "Work") => {
		await open(page, "none");
		await say(page, work);
		await expect(turns(page)).toHaveCount(1);
		// The answers to a request count a moment after it has come.
		if (work !== "Work")
			await expect(button(page, "Deny and stop")).not.toHaveAttribute(
				"aria-disabled",
			);
		await page.evaluate(
			(arrives) =>
				window.shellDev?.service.breaks("sendMessage", undefined, arrives),
			arrives,
		);
		await say(page, "Plot it");
	};
	/** Longer than Studio tries. */
	const wait = (page: Page) => page.waitForTimeout(2500);

	test("with Stop, where it had arrived", async ({ page }) => {
		await tries(page, true);
		await expect(held(page)).toContainText("Plot it");
		await button(page, "Stop").click();
		await wait(page);
		await expect(turns(page)).toHaveCount(1);
		await expect(field(page)).toHaveText("Plot it");
		await expect(composer(page)).toContainText(
			"Not sent: the turn was stopped",
		);
		expect(await got(page)).toEqual(["Work"]);
		await field(page).press("Enter");
		await expect(turns(page)).toHaveCount(2);
		expect(await got(page)).toEqual(["Work", "Plot it"]);
	});

	for (const [how, work] of [
		["Stop", "Work"],
		["Deny and stop", "Run touch one.txt"],
	])
		test(`with ${how}, where it had not`, async ({ page }) => {
			await tries(page, false, work);
			await button(page, how).click();
			await expect(composer(page)).toContainText(ONCE, { timeout: 9000 });
			await wait(page);
			await expect(turns(page)).toHaveCount(1);
			await expect(field(page)).toHaveText("Plot it");
			expect(await got(page)).toEqual([work]);
			// Sent again, it is tried again as any other.
			await does(page, (service) => service.breaks("sendMessage"));
			await field(page).press("Enter");
			await expect(turns(page)).toHaveCount(2);
			expect(await got(page)).toEqual([work, "Plot it"]);
		});

	/** This is not answered before it goes on. */
	const holds = (page: Page, route: "configureSession" | "sendMessage") =>
		page.evaluateHandle((route) => {
			const { service } = window.shellDev ?? {};
			if (!service) throw new Error("no service is pretended here");
			const { routes } = service;
			const answers = routes[route] as unknown as (
				...asked: unknown[]
			) => Promise<unknown>;
			let goesOn = () => {};
			const waits = new Promise<void>((go) => {
				goesOn = go;
			});
			Object.assign(routes, {
				[route]: async (...asked: unknown[]) => {
					Object.assign(routes, { [route]: answers });
					await waits;
					return answers(...asked);
				},
			});
			return { goesOn };
		}, route);
	for (const [how, takes, route] of [
		["waited for the limits that were chosen", "none", "configureSession"],
		["reached the service only after the turn", "steer", "sendMessage"],
	] as const)
		test(`with Stop, where it ${how}`, async ({ page }) => {
			await open(page, takes);
			await say(page, "Work");
			await expect(turns(page)).toContainText("sleep");
			const waits =
				route === "configureSession" ? await holds(page, route) : undefined;
			await limits(page).click();
			await page.getByRole("menuitemradio", { name: /^Read only/ }).click();
			await expect(composer(page)).toContainText("From the next turn");
			const comes = waits ?? (await holds(page, route));
			await page.waitForTimeout(300);
			await say(page, "Plot it");
			await page.waitForTimeout(300);
			await button(page, "Stop").click();
			await expect(turns(page).last()).toContainText("stopped");
			await comes.evaluate(({ goesOn }) => goesOn());
			await expect(composer(page)).toContainText(
				"Not sent: you pressed Stop before it had gone.",
			);
			await expect(field(page)).toHaveText("Plot it");
			await wait(page);
			await expect(turns(page)).toHaveCount(1);
			expect(await got(page)).toEqual(["Work"]);
			await field(page).press("Enter");
			await expect(turns(page)).toHaveCount(2);
			expect(await got(page)).toEqual(["Work", "Plot it"]);
		});

	for (const isLate of [false, true])
		test(`with Edit${isLate ? ", also where that is told late" : ""}`, async ({
			page,
		}) => {
			await tries(page, true);
			await expect(held(page)).toContainText("Plot it");
			if (isLate) await does(page, (service) => service.tells(false));
			await button(page, "Edit").click();
			await expect(field(page)).toHaveText("Plot it");
			await wait(page);
			await does(page, (service) => service.tells(true));
			await expect(held(page)).toHaveCount(0);
			await expect(field(page)).toHaveText("Plot it");
			await field(page).press("End");
			await field(page).pressSequentially(" in blue");
			await field(page).press("Enter");
			await does(page, (service) => service.finish());
			await expect(turns(page)).toHaveCount(2);
			expect(await got(page)).toEqual(["Work", "Plot it in blue"]);
		});

	test("with Withdraw", async ({ page }) => {
		await tries(page, true);
		await expect(held(page)).toContainText("Plot it");
		await button(page, "Withdraw").click();
		await wait(page);
		await expect(held(page)).toHaveCount(0);
		await does(page, (service) => service.finish());
		await wait(page);
		await expect(turns(page)).toHaveCount(1);
		expect(await got(page)).toEqual(["Work"]);
		await expect(field(page)).toHaveText("");
		await button(page, "Put back").click();
		await expect(field(page)).toHaveText("Plot it");
	});
});

test("Withdraw leaves the words that stand in the message box, and they are the person's to send", async ({
	page,
}) => {
	await open(page, "none");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	await inDoubt(page, "Plot it", true);
	// With something else in the box it is not cleared once it is told that Studio holds it.
	await field(page).press("End");
	await field(page).press("Shift+Enter");
	await field(page).pressSequentially("in blue");
	await does(page, (service) => service.tells(true));
	await expect(held(page)).toContainText("Plot it");
	await expect(composer(page)).toContainText("the agent gets it twice");
	await panel(page)
		.getByRole("button", { name: "Withdraw", exact: true })
		.click();
	await expect(held(page)).toHaveCount(0);
	await expect(field(page)).toHaveValue("Plot it\nin blue");
	await expect(composer(page)).not.toContainText("twice");
	await expect(
		panel(page).getByRole("button", { name: "Put back", exact: true }),
	).toHaveCount(0);
	await field(page).press("Enter");
	await does(page, (service) => service.finish());
	await expect(turns(page)).toHaveCount(2);
	expect(await got(page)).toEqual(["Work", "Plot it\nin blue"]);
});

test("one that may have gone before is still looked for after its next try was stopped", async ({
	page,
}) => {
	await open(page);
	await inDoubt(page, "Hello", true);
	// Nothing tells of the end but the next message.
	await does(page, (service) => service.end());
	await field(page).press("Enter");
	await isTwice(page);
	// It is opened again for as long as this test wants.
	const opened = await page.evaluateHandle(() => {
		const { routes } = window.shellDev?.service ?? {};
		if (!routes) throw new Error("no service is pretended here");
		const { readSession } = routes;
		let goesOn = () => {};
		const until = new Promise<void>((go) => {
			goesOn = go;
		});
		Object.assign(routes, {
			readSession: (id: string) => until.then(() => readSession(id)),
		});
		return { goesOn };
	});
	await field(page).press("Enter");
	await expect(turns(page).last()).toContainText("Starting Codex");
	await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
	await expect(composer(page)).toContainText(
		`Not sent again: you stopped it before Codex had started. ${MAY} ${TWICE}`,
	);
	await expect(field(page)).toHaveText("Hello");
	await opened.evaluate(({ goesOn }) => goesOn());
	await does(page, (service) => service.tells(true));
	await expect(turns(page)).toContainText("You wrote: Hello");
	// The agent has it, so nobody is to send it again.
	await expect(field(page)).toHaveText("");
	expect(await got(page)).toEqual(["Hello"]);
});
