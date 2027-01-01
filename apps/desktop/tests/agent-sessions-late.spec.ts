// What becomes of a session while nobody looks, or before it has begun: a start that is given up leaves nothing behind, one that
// somebody else opens again is followed again, and one that the runtime has thrown away can be read
// (docs/design/workspace-interaction.md, section 8). The service is pretended (`src/workspace/dev/sessionsStandIn.ts`).
import { expect, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";
import {
	card,
	composer,
	field,
	hears,
	held,
	limits,
	panel,
	turns,
} from "./live-panel";
import {
	asked,
	choose,
	comesBack,
	does,
	head,
	heard,
	holds,
	isClosedHere,
	missing,
	newSession,
	open,
	row,
	rows,
	say,
	send,
	stop,
} from "./sessions-page";

test.use({ baseURL: DEV });

/** How each session of the service stands, in the order in which they began. */
const states = (page: Page) =>
	page.evaluate(() =>
		[...(window.shellDev?.sessions.services.values() ?? [])].map(
			({ state }) => state,
		),
	);
/** Those that the service lists, whether anything was said in them or not. */
const listed = (page: Page) =>
	page.evaluate(async () =>
		((await window.shellDev?.sessions.routes.listSessions(1)) ?? []).map(
			({ session_id }) => session_id,
		),
	);
const starting = async (page: Page) => {
	await say(page, "Fold rna-7");
	await expect(turns(page)).toContainText("Starting Codex");
};
const isBack = async (page: Page) => {
	await expect(turns(page)).toHaveCount(0);
	await expect(field(page)).toHaveText("Fold rna-7");
	await expect(composer(page)).toContainText(
		"Not sent: you stopped it before Codex had started",
	);
};

test.describe("a start that is given up leaves nothing running and nothing in the list", () => {
	test("where its answer was lost", async ({ page }) => {
		await open(page);
		await does(page, (sessions) =>
			sessions.breaks("startSession", undefined, true),
		);
		await starting(page);
		await expect.poll(() => states(page)).toEqual(["idle"]);
		await stop(page).click();
		await isBack(page);
		await expect.poll(() => states(page)).toEqual(["closed"]);
		expect(await listed(page)).toEqual([]);
	});

	test("where it had begun, and what was chosen was being set", async ({
		page,
	}) => {
		await open(page);
		await does(page, (sessions) => {
			sessions.starts = 600;
			sessions.begins = (service) => {
				service.delay = 1500;
			};
		});
		await starting(page);
		await choose(page, /^Ask first/);
		await expect.poll(() => states(page)).toEqual(["idle"]);
		await page.waitForTimeout(200);
		await stop(page).click();
		await isBack(page);
		await expect.poll(() => states(page)).toEqual(["closed"]);
		await page.waitForTimeout(1500);
		await expect(rows(page)).toHaveCount(0);
		await expect(head(page)).toHaveText("New session");
		await expect(composer(page)).toContainText("Ask first");
		// Sent again it is another one, with what was chosen.
		await does(page, (sessions) => {
			sessions.begins = undefined;
		});
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Fold rna-7");
		expect(await heard(page, "session-1")).toEqual([]);
		const [first, second] = await asked(page, "startSession");
		expect(second[1].request_id).not.toBe(first[1].request_id);
		expect(second[1].preset).toBe("ask");
	});

	test("where nobody answers at first", async ({ page }) => {
		await open(page);
		await does(page, (sessions) => {
			sessions.breaks("startSession", undefined, true);
			sessions.breaks("withdrawStart");
			sessions.breaks("withdrawStart", {
				status: 503,
				code: null,
				detail: "Not now.",
				record: null,
			});
		});
		await starting(page);
		await expect.poll(() => states(page)).toEqual(["idle"]);
		await stop(page).click();
		await isBack(page);
		await expect
			.poll(() => states(page), { timeout: 8000 })
			.toEqual(["closed"]);
		expect(await asked(page, "withdrawStart")).toHaveLength(3);
		// What was refused is not asked for again.
		await does(page, (sessions) => {
			sessions.starts = 500;
			sessions.breaks("withdrawStart", {
				status: 409,
				code: "refused",
				detail: "It is not a start.",
				record: null,
			});
		});
		await field(page).press("Enter");
		await stop(page).click();
		await page.waitForTimeout(1500);
		expect(await asked(page, "withdrawStart")).toHaveLength(4);
	});
});

test("a message that the service may have taken before it stopped is not sent again by itself, though its session can be opened again", async ({
	page,
}) => {
	await open(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	await does(page, (sessions) => sessions.of("session-1").diesSending());
	await say(page, "Go on");
	await expect(composer(page)).toContainText(
		"The agent may have this message already",
	);
	await expect(field(page)).toHaveText("Go on");
	expect(await asked(page, "resumeSession")).toEqual([]);
	// The person decides, and then it goes.
	await field(page).press("Enter");
	await expect(turns(page).last()).toContainText("You wrote: Go on");
});

test("a message that arrives after somebody has closed its session and opened it again is seen there", async ({
	page,
}) => {
	await open(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	await does(page, (sessions) => {
		sessions.of("session-1").delay = 600;
	});
	await say(page, "Go on");
	await does(page, async (sessions) => {
		sessions.of("session-1").end();
		await sessions.routes.resumeSession(1, "session-1", {
			request_id: "other",
		});
	});
	await expect(turns(page).last()).toContainText("You wrote: Go on");
	await expect(turns(page)).toHaveCount(2);
	await expect(field(page)).toHaveText("");
	expect(await heard(page, "session-1")).toEqual(["Hello", "Go on"]);
});

test("where a session goes on as another one, what that one tells of the past is no news", async ({
	page,
}) => {
	await open(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	await does(page, (sessions) => {
		sessions.of("session-1").end();
		sessions.goesOnAsAnother = true;
		sessions.begins = async ({ routes }) => {
			for (const text of ["Hello", "Fold it"])
				await routes.sendMessage("session-2", { message_id: text, text });
		};
	});
	await page.waitForTimeout(200);
	const spoken = await hears(page);
	const opens = await holds(page, "resumeSession");
	await say(page, "Go on");
	await expect(turns(page).last()).toContainText("Starting Codex");
	await stop(page).click();
	await opens.goesOn();
	await expect(turns(page).last()).toContainText("You wrote: Fold it");
	await page.waitForTimeout(500);
	expect(await spoken()).not.toContain("Done");
});

test("a message that is stopped while its session is opened again comes back, and the session is there", async ({
	page,
}) => {
	await open(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	await does(page, (sessions) => sessions.of("session-1").end());
	await expect(page.locator("[data-slot=agent-turn]")).toHaveCount(1);
	await page.waitForTimeout(200);
	const opens = await holds(page, "resumeSession");
	await say(page, "Go on");
	await expect(turns(page).last()).toContainText("Starting Codex");
	await field(page).fill("more words");
	await stop(page).click();
	await expect(turns(page)).toHaveCount(1);
	await expect(field(page)).toHaveText("Go on\nmore words");
	await opens.goesOn();
	await expect.poll(() => states(page)).toEqual(["idle"]);
	await page.waitForTimeout(200);
	// It is followed: what somebody else says there is seen.
	await does(page, (sessions) =>
		sessions.of("session-1").routes.sendMessage("session-1", {
			message_id: "other",
			text: "From elsewhere",
		}),
	);
	await expect(turns(page).last()).toContainText("You wrote: From elsewhere");
	expect(await heard(page, "session-1")).toEqual(["Hello", "From elsewhere"]);
});

test("a session that somebody else opens again is followed again, and can need the person", async ({
	page,
}) => {
	await open(page, { has: 1 });
	await newSession(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	await does(page, (sessions) => sessions.of("session-2").end());
	await row(page, /Is this stem/).click();
	await does(page, async (sessions) => {
		await sessions.routes.resumeSession(1, "session-2", {
			request_id: "other",
		});
		await sessions.of("session-2").routes.sendMessage("session-2", {
			message_id: "other",
			text: "Run touch one.txt",
		});
	});
	await comesBack(page);
	await expect(row(page, /^Hello/)).toContainText("Needs you");
	await page.getByRole("button", { name: "Show", exact: true }).click();
	await expect(card(page)).toContainText("touch one.txt");
});

test.describe("a conversation that the runtime has thrown away", () => {
	const gone = async (page: Page) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (sessions) => {
			const one = sessions.of("session-1");
			one.end();
			one.isGone = true;
		});
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"Codex does not have this conversation any more. You can still read it here.",
		);
	};

	test("can be read, and what was written for it goes on in a new session", async ({
		page,
	}) => {
		await gone(page);
		await expect(field(page)).toHaveText("Go on");
		await expect(turns(page)).toHaveCount(1);
		await expect(row(page, /^Hello/)).toContainText("ended");
		await expect(row(page, /^Hello/)).toHaveAccessibleDescription(
			/Codex does not have this conversation any more/,
		);
		await expect(composer(page)).toContainText(
			"Not sent: this session can only be read now",
		);
		await expect(send(page)).toHaveAccessibleDescription(
			/“Go on in a new session” takes your words along/,
		);
		// It is not tried over and over.
		await field(page).press("Enter");
		await page.waitForTimeout(300);
		expect(await asked(page, "resumeSession")).toHaveLength(1);
		await composer(page)
			.getByRole("button", { name: "Go on in a new session" })
			.click();
		await expect(head(page)).toHaveText("New session");
		await expect(field(page)).toBeFocused();
		await expect(field(page)).toHaveText("Go on");
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Go on");
		expect(await heard(page, "session-2")).toEqual(["Go on"]);
		// The words went along, and the old one is as it was.
		await row(page, /^Hello/).click();
		await expect(turns(page)).toHaveCount(1);
		await expect(field(page)).toHaveText("");
	});

	test("adds to what stands in the new session already", async ({ page }) => {
		await open(page);
		await field(page).fill("Something else");
		await expect(field(page)).toHaveText("Something else");
		await does(page, async (sessions) => {
			const one = await sessions.has("Old", 60_000, ["Hello"]);
			one.end();
			one.isGone = true;
		});
		await comesBack(page);
		await row(page, /^Old/).click();
		await expect(send(page)).toHaveAccessibleDescription(
			"Write a message first",
		);
		await expect(limits(page)).toHaveAccessibleName(/^Limits: Work in/);
		await say(page, "Go on");
		await composer(page)
			.getByRole("button", { name: "Go on in a new session" })
			.click();
		await expect(field(page)).toHaveText("Go on\nSomething else");
	});
});

for (const [what, words] of [
	["asks", "Run touch one.txt"],
	["works", "Work on it"],
])
	test(`a session that is removed while it ${what} asks and does nothing any more`, async ({
		page,
	}) => {
		await open(page, { has: 1 });
		await say(page, words);
		await expect(turns(page)).toHaveCount(1);
		// The message stands there before the service has begun the session.
		await expect.poll(async () => (await states(page)).length).toBe(2);
		const spoken = await hears(page);
		await does(page, (sessions) => sessions.remove("session-2"));
		await expect(composer(page)).toContainText(
			"This session is not in this project any more. You can still read it here.",
		);
		await expect(card(page)).toHaveCount(0);
		await expect(stop(page)).toHaveCount(0);
		await expect(turns(page)).toContainText("Interrupted");
		await expect(row(page, new RegExp(words))).toContainText("removed");
		// Its limits hold for nothing any more.
		await expect(limits(page)).toHaveCount(0);
		await row(page, /Is this stem/).click();
		await expect(turns(page)).toContainText("Is this stem conserved?");
		await expect(page.locator("[data-slot=other-session-waits]")).toHaveCount(
			0,
		);
		expect(await spoken()).toContain(
			"This session is not in this project any more. You can still read it here",
		);
	});

test("what is in doubt stays so until the service has been asked again since", async ({
	page,
}) => {
	await open(page);
	await say(page, "Work");
	await expect(turns(page)).toContainText("sleep");
	await does(page, (sessions) =>
		sessions.of("session-1").breaks("interruptSession"),
	);
	const stops = await holds(page, "interruptSession", "session-1");
	await stop(page).click();
	await stops.isAsked();
	// The window comes to the front between the press and the answer that is lost, and asks how the session is.
	const first = await holds(page, "readSession", "session-1");
	await comesBack(page);
	await first.isAsked();
	await first.goesOn();
	await page.waitForTimeout(200);
	const second = await holds(page, "readSession", "session-1");
	await stops.goesOn();
	const doubt = "Studio does not know whether the turn is stopped";
	await expect(composer(page)).toContainText(doubt);
	await second.isAsked();
	// What is told meanwhile says nothing of it.
	await does(page, (sessions) =>
		sessions
			.of("session-1")
			.routes.configureSession("session-1", { model: "large" }),
	);
	await expect(composer(page)).toContainText("from Small to Large");
	expect(await composer(page).textContent()).toContain(doubt);
	await second.goesOn();
	await expect(composer(page)).toContainText(
		"The turn still runs. Studio does not know whether your Stop arrived.",
	);
});

test("a closed session that somebody removes says so, and gives what is written to it a new one", async ({
	page,
}) => {
	await open(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	await does(page, (sessions) => {
		sessions.of("session-1").end();
		sessions.remove("session-1");
	});
	await isClosedHere(page, /Hello/);
	// The window does not know that yet.
	await say(page, "Go on");
	await expect(composer(page)).toContainText(
		"This session is not in this project any more. You can still read it here.",
	);
	await expect(composer(page)).toContainText(
		"Not sent: “Go on in a new session” takes your words along",
	);
	await expect(composer(page)).not.toContainText("no such session");
	await expect(field(page)).toHaveText("Go on");
	await expect(row(page, /Hello/)).toContainText("removed");
	await expect(row(page, /Hello/)).not.toHaveAccessibleDescription(
		/Last used now/,
	);
	await composer(page)
		.getByRole("button", { name: "Go on in a new session" })
		.click();
	await expect(field(page)).toHaveText("Go on");
	await expect(turns(page)).toHaveCount(0);
});

test("one that somebody closes and removes says so to a message too, where its end has not been heard", async ({
	page,
}) => {
	await open(page, { has: 1 });
	await row(page, /Is this stem/).click();
	await expect(turns(page)).toContainText("Is this stem conserved?");
	await newSession(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	await does(page, (sessions) => {
		const one = sessions.of("session-2");
		one.tells(false);
		one.end();
		sessions.remove("session-2");
	});
	await say(page, "Go on");
	await expect(composer(page)).toContainText(
		"This session is not in this project any more. You can still read it here.",
	);
	await expect(composer(page)).toContainText(
		"Not sent: “Go on in a new session” takes your words along",
	);
	await expect(composer(page)).not.toContainText("no such session");
	await expect(field(page)).toHaveText("Go on");
	// What it told last changes nothing.
	await does(page, (sessions) => sessions.of("session-2").tells(true));
	await expect(row(page, /Hello/)).toContainText("removed");
	await expect(composer(page)).toContainText("not in this project any more");
	// Nor has it anything to do with another that is open.
	await expect(row(page, /Is this stem/)).not.toContainText("removed");
	await row(page, /Is this stem/).click();
	await expect(turns(page)).toContainText("Is this stem conserved?");
	await expect(composer(page)).not.toContainText("any more");
});

test("one that the service says it does not know is not said to be removed while its list has it", async ({
	page,
}) => {
	await open(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	await does(page, (sessions) => {
		const one = sessions.of("session-1");
		one.tells(false);
		one.end();
		const { resumeSession } = sessions.routes;
		Object.assign(sessions.routes, {
			resumeSession: async () => {
				Object.assign(sessions.routes, { resumeSession });
				throw {
					status: 404,
					code: "unknown_session",
					detail: "There is no such session.",
				};
			},
		});
	});
	await say(page, "Go on");
	await expect(composer(page)).toContainText(
		"Not sent: the session was not opened again. There is no such session.",
	);
	await expect(composer(page)).not.toContainText("any more");
	await does(page, (sessions) => sessions.of("session-1").tells(true));
	await isClosedHere(page, /Hello/);
	await field(page).press("Enter");
	await expect(turns(page).last()).toContainText("You wrote: Go on");
});

test("one that runs is not said to be removed because its name was not kept and the list leaves it out", async ({
	page,
}) => {
	await open(page);
	await say(page, "Run touch one.txt");
	await expect(card(page)).toContainText("Allow once");
	await does(page, ({ routes }) => {
		const { listSessions } = routes;
		Object.assign(routes, {
			listSessions: async (project: number) => {
				const listed = await listSessions(project);
				document.body.dataset.listed = "without it";
				return listed.filter(({ session_id }) => session_id !== "session-1");
			},
			renameSession: async () => {
				throw {
					status: 404,
					code: "unknown_session",
					detail: "There is no such session.",
				};
			},
		});
	});
	await row(page, /Run touch/).focus();
	await page.keyboard.press("F2");
	await page.keyboard.type("Stem");
	await page.keyboard.press("Enter");
	await expect(page.locator("body")).toHaveAttribute("data-listed", /./);
	// What the window makes of the list comes right after it.
	await expect(page.locator("[data-slot=name-field]")).toHaveCount(0);
	await page.waitForTimeout(300);
	await expect(card(page)).toContainText("Allow once");
	await expect(composer(page)).not.toContainText("any more");
});

for (const [what, answers] of [
	["fails", "fails"],
	["came late, and a later one has it", "late"],
] as const)
	test(`a session is not said to be removed where the list ${what}`, async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await page.evaluate((answers) => {
			const { sessions } = window.shellDev ?? {};
			if (!sessions) throw new Error("no sessions");
			const one = sessions.of("session-1");
			one.tells(false);
			one.end();
			const { resumeSession, listSessions } = sessions.routes;
			let asked = 0;
			Object.assign(sessions.routes, {
				resumeSession: async () => {
					Object.assign(sessions.routes, {
						resumeSession,
						listSessions: async (project: number) => {
							if (answers === "late" && ++asked > 1)
								return listSessions(project);
							await new Promise((go) => setTimeout(go, 600));
							Object.assign(sessions, { hasAnswered: true });
							if (answers === "late") return [];
							throw { status: 503, code: null, detail: "Not now." };
						},
					});
					throw {
						status: 404,
						code: "unknown_session",
						detail: "There is no such session.",
					};
				},
			});
		}, answers);
		await field(page).fill("Go on");
		await field(page).press("Enter");
		if (answers === "late") await comesBack(page);
		await page.waitForFunction(
			() => "hasAnswered" in (window.shellDev?.sessions ?? {}),
		);
		await expect(composer(page)).toContainText(
			"Not sent: the session was not opened again. There is no such session.",
		);
		await expect(composer(page)).not.toContainText("any more");
		await expect(composer(page)).not.toContainText("in a new session");
	});

test("a session that the service cannot find twice in a row is not said to be removed while its list has it", async ({
	page,
}) => {
	await open(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	const spoken = await hears(page);
	await does(page, (sessions) => {
		const one = sessions.of("session-1");
		const { load } = one;
		// It starts again once more while it reads the session.
		Object.assign(one, { load: async () => Object.assign(one, { load }) });
		one.restart();
	});
	await expect(composer(page)).toContainText(
		"What you see may be out of date: Studio's service stopped and has started again.",
	);
	await expect(composer(page)).not.toContainText("out of date", {
		timeout: 9000,
	});
	expect((await spoken()).join()).not.toContain("any more");
	await say(page, "Go on");
	await expect(turns(page).last()).toContainText("You wrote: Go on");
});

test("a message that is held stands in one place, also where the list leaves its session out for a moment", async ({
	page,
}) => {
	await open(page);
	await say(page, "Work on it");
	await expect(turns(page)).toContainText("sleep");
	await does(page, (sessions) => {
		void sessions.of("session-1").routes.sendMessage("session-1", {
			message_id: "one",
			text: "Then plot it",
			after_turn: true,
		});
	});
	await expect(held(page)).toContainText("Then plot it");
	// Nobody answers for a moment, and the list cannot read its row.
	await does(page, (sessions) => {
		const { listSessions } = sessions.routes;
		Object.assign(sessions, { has_: listSessions });
		Object.assign(sessions.routes, { listSessions: async () => [] });
		sessions.of("session-1").disconnect();
	});
	await comesBack(page);
	await expect(composer(page)).toContainText("not in this project any more", {
		timeout: 9000,
	});
	await expect(field(page)).toHaveText("Then plot it");
	await does(page, (sessions) => {
		const { has_ } = sessions as unknown as { has_: () => unknown };
		Object.assign(sessions.routes, { listSessions: has_ });
	});
	await comesBack(page);
	await expect(composer(page)).not.toContainText("any more");
	await expect(held(page)).toContainText("Then plot it");
	await expect(field(page)).toHaveText("");
});

test("a session whose past cannot be read is not taken for an empty one", async ({
	page,
}) => {
	await open(page, { has: 1 });
	await does(page, (sessions) => sessions.of("session-1").isThere(false));
	await row(page, /Is this stem/).click();
	await expect(turns(page)).toHaveCount(0);
	const all = panel(page);
	await expect(all).toContainText("Not read yet", { timeout: 9000 });
	await expect(all).toContainText("What was said in this session is kept.");
	await expect(all.locator("[data-slot=empty-conversation]")).toHaveCount(0);
	await expect(composer(page)).toContainText("This session could not be read:");
	await field(page).fill("Go on");
	await field(page).press("Enter");
	await expect(composer(page)).toContainText(
		"Nothing can be sent before this session has been read.",
	);
	await expect(composer(page)).not.toContainText("Studio is reading");
	await does(page, (sessions) => sessions.of("session-1").isThere(true));
	await expect(turns(page)).toHaveCount(1, { timeout: 9000 });
	await expect(all).not.toContainText("Not read yet");
});

test("a session that is gone on with stands first in the list, as used now", async ({
	page,
}) => {
	await open(page, { has: 2 });
	await expect(rows(page).last()).toContainText("Is this stem conserved?");
	await expect(rows(page).last()).not.toContainText("now");
	await row(page, /Is this stem/).click();
	// Until it has been read, nothing goes there.
	await expect(limits(page)).not.toHaveText("Reading…");
	await say(page, "Go on");
	await expect(turns(page)).toHaveCount(2);
	await expect(rows(page).first()).toContainText("Is this stem conserved?");
	await expect(rows(page).first()).toContainText("now");
});

test("a session that somebody has removed is said to be removed, and what was said in it stays here", async ({
	page,
}) => {
	await open(page, { has: 2 });
	await row(page, /Is this stem/).click();
	await expect(turns(page)).toHaveCount(1);
	await row(page, /^Fold rna/).click();
	await does(page, (sessions) => sessions.remove("session-1"));
	await comesBack(page);
	await expect(row(page, /Is this stem/)).toHaveAccessibleDescription(
		/It is not in this project any more/,
	);
	// The name gives way to that, however long it is: a value without room stands in a line below, which is not seen.
	const whole = await row(page, /Is this stem/).boundingBox();
	const value = await row(page, /Is this stem/)
		.getByText("removed")
		.boundingBox();
	if (!whole || !value) throw new Error("no value");
	expect(value.y + value.height).toBeLessThan(whole.y + whole.height);
	await row(page, /Is this stem/).click();
	await expect(turns(page)).toHaveCount(1);
	await expect(composer(page)).toContainText(
		"This session is not in this project any more. You can still read it here.",
	);
	await expect(composer(page)).not.toContainText("out of date");
	await field(page).fill("Go on");
	await expect(send(page)).toHaveAccessibleDescription(
		/“Go on in a new session” takes your words along/,
	);
	await composer(page)
		.getByRole("button", { name: "Go on in a new session" })
		.click();
	await expect(head(page)).toHaveText("New session");
	await expect(field(page)).toHaveText("Go on");
});

test.describe("a closed session whose runtime is missing", () => {
	const signsIn = (page: Page) =>
		does(page, (sessions) => {
			const [offer] = sessions.offers;
			sessions.offers = [
				{
					...offer,
					auth: {
						...offer.auth,
						state: "signed-in",
						method: "apiKey",
					} as never,
				},
			];
		});

	test("can be read, says why it cannot go on, and leads to what helps", async ({
		page,
	}) => {
		await open(page, { offers: "signed-out", has: 1 });
		await does(page, (sessions) => sessions.of("session-1").end());
		await row(page, /Is this stem/).click();
		await expect(turns(page)).toHaveCount(1);
		const line = composer(page).getByText(
			"Codex is not signed in. You can read this session, and go on in it after that.",
		);
		await expect(line).toBeVisible();
		await expect(missing(page)).toHaveCount(0);
		await field(page).fill("Go on");
		await expect(send(page)).toHaveAccessibleDescription(
			"Codex is not signed in",
		);
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("Go on");
		expect(await asked(page, "resumeSession")).toEqual([]);
		await composer(page).getByRole("button", { name: "What to do" }).click();
		await expect(line).toHaveCount(0);
		await expect(missing(page)).toBeFocused();
		await expect(missing(page).locator("code")).toHaveText("codex login");
		// That Studio has looked is told once somebody has asked it to: it may have found the same.
		await expect(missing(page)).not.toContainText("Studio asked Codex at");
		await missing(page).getByRole("button", { name: "Look again" }).click();
		await expect(missing(page)).toContainText(
			/Studio asked Codex at \d\d:\d\d:\d\d whether you are signed in\./,
		);
		// And the answer is in: it is not to be that the person is signed in by the time it comes.
		await expect(
			missing(page).getByRole("button", { name: "Look again" }),
		).toBeVisible();
		await signsIn(page);
		const said = await hears(page);
		const look = missing(page).getByRole("button", { name: "Look again" });
		await look.focus();
		await page.keyboard.press("Enter");
		await expect(missing(page)).toHaveCount(0);
		await expect(field(page)).toBeFocused();
		expect(await said()).toEqual(["Codex is ready"]);
		// The Enter that looked, pressed twice, would send nothing yet.
		await page.waitForTimeout(700);
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
	});

	test("goes on once the person has put that right and comes back", async ({
		page,
	}) => {
		await open(page, { offers: "signed-out", has: 1 });
		await does(page, (sessions) => sessions.of("session-1").end());
		await row(page, /Is this stem/).click();
		await expect(composer(page)).toContainText("Codex is not signed in");
		await signsIn(page);
		await comesBack(page);
		await expect(composer(page)).not.toContainText("Codex is not signed in");
		await say(page, "Go on");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
	});
});

test("a list that cannot be read is said each time, and whoever tries again is in the list when it is there", async ({
	page,
}) => {
	await open(page, { has: 1 });
	const REFUSED = {
		status: 503,
		code: null,
		detail: "Studio is stopping.",
		record: null,
	};
	await page.evaluate((as) => {
		for (let i = 0; i < 2; i++)
			window.shellDev?.sessions.breaks("listSessions", as);
	}, REFUSED);
	await comesBack(page);
	const again = page.getByRole("button", { name: "Try again", exact: true });
	const said = page.getByRole("status").filter({
		hasText: "The sessions could not be read. Studio is stopping.",
	});
	await expect(said).toHaveCount(1);
	const words = await said.locator("span").elementHandle();
	await again.focus();
	await page.keyboard.press("Enter");
	// The same words come anew, so that they are read out again, and the button that was pressed stays.
	await expect.poll(() => words?.evaluate((el) => el.isConnected)).toBe(false);
	await expect(said).toHaveCount(1);
	await expect(again).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(again).toHaveCount(0);
	await expect(rows(page).getByRole("button").first()).toBeFocused();
});
