// No turn runs under other limits than the button showed when the person sent the message, whatever happened to the session before:
// it was closed, the service started again, another window chose something, or an answer was lost
// (docs/design/workspace-interaction.md, section 8). The service is pretended (`src/workspace/dev/sessionsStandIn.ts`).
import { expect, type Page, test } from "@playwright/test";
import type { ConfigureSession } from "../src/agent-bridge/types";
import { DEV } from "./components-page";
import { composer, field, hears, limits, panel, turns } from "./live-panel";
import {
	asked,
	choose,
	comesBack,
	does,
	heard,
	holds,
	newSession,
	open,
	ranWith,
	row,
	rows,
	say,
	send,
	stop,
} from "./sessions-page";

test.use({ baseURL: DEV });

const shows = (page: Page, label: string) =>
	expect(limits(page)).toHaveAccessibleName(new RegExp(`^Limits: ${label}`));
const READ_ONLY = /^Read only/;
const ASK = /^Ask first/;
const PROJECT = /^Work in this project/;
const chooseModel = async (page: Page, name: string) => {
	await composer(page)
		.getByRole("button", { name: /^Model: / })
		.click();
	await page.getByRole("menuitemradio", { name }).click();
};
/** By another window. No event tells of it between two turns. */
const elsewhere = (page: Page, what: ConfigureSession) =>
	page.evaluate(
		(what) =>
			window.shellDev?.sessions
				.of("session-1")
				.routes.configureSession("session-1", what),
		what,
	);
/** A session whose first turn ran under Read only. */
async function begun(page: Page) {
	await open(page);
	await choose(page, READ_ONLY);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
}
const goesOn = async (page: Page, turn = 2) => {
	await say(page, "Go on");
	await expect(turns(page)).toHaveCount(turn);
	await expect(turns(page).last()).toContainText("You wrote: Go on");
};

test.describe("a session that is opened again runs with what the button shows", () => {
	for (const [is, first, then, label, ran] of [
		["looser", READ_ONLY, PROJECT, "Work in this project", "project"],
		["tighter", PROJECT, READ_ONLY, "Read only", "read-only"],
	] as const)
		for (const [what, ends] of [
			["the service started again", "restart"],
			["the session was closed", "end"],
		] as const)
			test(`where a ${is} choice was never used before ${what}`, async ({
				page,
			}) => {
				await open(page);
				await choose(page, first);
				await say(page, "Hello");
				await expect(turns(page)).toContainText("You wrote: Hello");
				await choose(page, then);
				await shows(page, label);
				const spoken = await hears(page);
				await page.evaluate(
					(ends) => window.shellDev?.sessions.of("session-1")[ends](),
					ends,
				);
				// The window has it from its record by now.
				await expect
					.poll(() =>
						page.evaluate(
							() => window.shellDev?.sessions.of("session-1").state,
						),
					)
					.toBe("closed");
				await page.waitForTimeout(300);
				await shows(page, label);
				await goesOn(page);
				expect((await ranWith(page, "session-1")).at(-1)).toBe(ran);
				await shows(page, label);
				// The person chose that here.
				await expect(composer(page)).not.toContainText("changed elsewhere");
				expect((await spoken()).join()).not.toContain("changed elsewhere");
			});

	test("where another window had chosen something before the service started again, which is said", async ({
		page,
	}) => {
		await begun(page);
		await elsewhere(page, { preset: "project" });
		await does(page, (sessions) => sessions.of("session-1").restart());
		await shows(page, "Work in this project");
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Read only to Work in this project",
		);
		await goesOn(page);
		expect((await ranWith(page, "session-1")).at(-1)).toBe("project");
	});

	test("and with the strictest limits where the service cannot say which ones it has", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await shows(page, "Work in this project");
		await does(page, (sessions) => {
			const one = sessions.of("session-1");
			const read = one.routes.readSession;
			Object.assign(one.routes, {
				readSession: async (id: string) => ({
					...(await read(id)),
					settings: { now: { preset: null, network: "off" }, next: null },
				}),
			});
			one.restart();
		});
		await shows(page, "Read only");
		await goesOn(page);
		expect((await ranWith(page, "session-1")).at(-1)).toBe("read-only");
	});

	test("and with the model that it had, also where it goes on as another one", async ({
		page,
	}) => {
		await begun(page);
		await does(page, (sessions) => {
			sessions.of("session-1").end();
			sessions.goesOnAsAnother = true;
		});
		await say(page, "Go on");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-2")).toEqual(["read-only"]);
		const set = await page.evaluate(() =>
			window.shellDev?.sessions
				.of("session-2")
				.asked.filter(({ route }) => route === "configureSession")
				.map(({ with: [, what] }) => what),
		);
		expect(set).toEqual([{ preset: "read-only", model: "small" }]);
	});
});

test.describe("what another window chose in a closed session is not undone without a word", () => {
	/** The session is closed here. Another window opens it, chooses this and closes it again, and nothing tells this window so. */
	const unheard = async (page: Page, what: ConfigureSession, ends = true) => {
		await does(page, (sessions) => sessions.of("session-1").end());
		// The window has heard of the end by now, and hears nothing of what comes after it.
		await page.waitForTimeout(200);
		await page.evaluate(
			async ([what, ends]) => {
				const sessions = window.shellDev?.sessions;
				await sessions?.routes.resumeSession(1, "session-1", {
					request_id: "other",
				});
				const one = sessions?.of("session-1");
				await one?.routes.configureSession("session-1", what);
				if (ends) one?.end();
			},
			[what, ends] as const,
		);
	};
	const isAsked = async (page: Page, line: string) => {
		await expect(composer(page)).toContainText(
			`Not sent: this session was changed elsewhere, ${line}. Send it again if that is right.`,
		);
		await expect(field(page)).toHaveText("Go on");
		await expect(turns(page)).toHaveCount(1);
	};
	const goes = async (page: Page, ran: string) => {
		await field(page).press("Enter");
		await expect(turns(page)).toHaveCount(2);
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect((await ranWith(page, "session-1")).at(-1)).toBe(ran);
	};

	for (const [is, first, what, label, ran] of [
		["tightened", PROJECT, "read-only", "Read only", "read-only"],
		["loosened", READ_ONLY, "project", "Work in this project", "project"],
	] as const)
		for (const [how, ends] of [
			["it is still open there", false],
			["it was closed there again", true],
		] as const)
			test(`where it was ${is}, and ${how}`, async ({ page }) => {
				await open(page);
				await choose(page, first);
				await say(page, "Hello");
				await expect(turns(page)).toContainText("You wrote: Hello");
				await unheard(page, { preset: what }, ends);
				await say(page, "Go on");
				await isAsked(
					page,
					ran === "project"
						? "from Read only to Work in this project"
						: "from Work in this project to Read only",
				);
				await shows(page, label);
				await expect(composer(page)).not.toContainText(
					"This session was changed",
				);
				await goes(page, ran);
			});

	test("where the service has started again since", async ({ page }) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await unheard(page, { preset: "read-only" });
		await does(page, (sessions) => sessions.of("session-1").restart());
		await say(page, "Go on");
		await isAsked(page, "from Work in this project to Read only");
		await shows(page, "Read only");
		await goes(page, "read-only");
	});

	test("where it is closed before this window hears of the choice, and the message is quicker", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, async (sessions) => {
			const one = sessions.of("session-1");
			one.tells(false);
			await one.routes.configureSession("session-1", { preset: "read-only" });
			one.end();
		});
		await say(page, "Go on");
		await isAsked(page, "from Work in this project to Read only");
		await does(page, (sessions) => sessions.of("session-1").tells(true));
		await shows(page, "Read only");
		await goes(page, "read-only");
	});

	test("nor by a looser choice that was made here since", async ({ page }) => {
		await open(page);
		await choose(page, ASK);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await unheard(page, { preset: "read-only" });
		await choose(page, PROJECT);
		await shows(page, "Work in this project");
		await say(page, "Go on");
		await isAsked(page, "from Work in this project to Read only");
		await shows(page, "Read only");
		// Chosen once more, it counts.
		await choose(page, PROJECT);
		await goes(page, "project");
	});

	test("while the same choice in both windows needs no word", async ({
		page,
	}) => {
		await begun(page);
		await unheard(page, { preset: "project" });
		await choose(page, PROJECT);
		await goesOn(page);
		await expect(composer(page)).not.toContainText("Not sent");
		expect((await ranWith(page, "session-1")).at(-1)).toBe("project");
	});

	test("while a model that the service lost as it started again is no choice of anybody's", async ({
		page,
	}) => {
		await begun(page);
		await say(page, "Work on it");
		await expect(turns(page).last()).toContainText("sleep");
		await chooseModel(page, "Large");
		await expect(composer(page)).toContainText("From the next turn: Large");
		// The message is quicker than the news.
		await does(page, (sessions) => {
			const one = sessions.of("session-1");
			one.tells(false);
			one.restart();
			// It names the one of the last turn.
			const read = one.routes.readSession;
			Object.assign(one.routes, {
				readSession: async (id: string) => {
					const view = await read(id);
					const { now, next } = view.settings ?? {};
					return {
						...view,
						settings: { now: { ...now, model: now?.model ?? "small" }, next },
					};
				},
			});
		});
		await say(page, "Go on");
		await expect(field(page)).toHaveText("");
		await expect
			.poll(() =>
				page.evaluate(() =>
					window.shellDev?.sessions
						.of("session-1")
						.asked.filter(({ route }) => route === "sendMessage")
						.map(({ with: [, what] }) => what)
						.at(-1),
				),
			)
			.toMatchObject({ text: "Go on", runs_with: { model: "large" } });
		await does(page, (sessions) => sessions.of("session-1").tells(true));
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		await expect(composer(page)).not.toContainText("Not sent");
	});

	test("while a choice that was made here since counts where nobody else chose", async ({
		page,
	}) => {
		await begun(page);
		await does(page, (sessions) => sessions.of("session-1").end());
		await choose(page, PROJECT);
		await goesOn(page);
		expect((await ranWith(page, "session-1")).at(-1)).toBe("project");
	});

	test("and where it cannot be read, the message does not go", async ({
		page,
	}) => {
		await begun(page);
		await does(page, (sessions) => {
			sessions.of("session-1").end();
		});
		await page.waitForTimeout(200);
		await does(page, (sessions) => {
			// One for the panel, which goes on with what it knows, and one for the message.
			for (const _ of "12")
				sessions.of("session-1").breaks("readSession", {
					status: 500,
					code: null,
					detail: "It broke.",
					record: null,
				});
		});
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"Not sent: Studio could not read what this session goes on with. It broke.",
		);
		await goes(page, "read-only");
	});
});

test("nothing goes to a session before it is known what it runs with", async ({
	page,
}) => {
	await open(page, { has: 1 });
	await elsewhere(page, { preset: "read-only" });
	const reads = await holds(page, "readSession", "session-1");
	await row(page, /Is this stem/).click();
	await expect(turns(page)).toHaveCount(1);
	await expect(limits(page)).toHaveAccessibleName("Limits: Reading…");
	await field(page).fill("Go on");
	await expect(send(page)).toHaveAccessibleDescription(
		"Studio is reading this session. You can send this in a moment.",
	);
	await field(page).press("Enter");
	await expect(field(page)).toHaveText("Go on");
	await limits(page).click();
	await expect(page.getByRole("menuitemradio", { checked: true })).toHaveCount(
		0,
	);
	await page.keyboard.press("Escape");
	await reads.goesOn();
	await shows(page, "Read only");
	await field(page).press("Enter");
	await expect(turns(page)).toHaveCount(2);
	expect((await ranWith(page, "session-1")).at(-1)).toBe("read-only");
});

test("nor does a message that failed, which says why and can be sent again a moment later", async ({
	page,
}) => {
	await open(page);
	await say(page, "Fail");
	await expect(turns(page)).toContainText("The model is overloaded.");
	await does(page, (sessions) => {
		const one = sessions.of("session-1");
		for (let i = 0; i < 3; i++) one.breaks("configureSession", undefined, true);
	});
	const hold = await holds(page, "readSession", "session-1");
	await choose(page, READ_ONLY);
	await expect(limits(page)).toHaveAccessibleName("Limits: Reading…");
	const again = turns(page).getByRole("button", { name: /^(Try again|Retry)/ });
	await again.click();
	const reads =
		"Not sent again: Studio is still reading this session. Try it in a moment.";
	await expect(composer(page)).toContainText(reads);
	await hold.goesOn();
	await shows(page, "Read only");
	expect(await heard(page, "session-1")).toEqual(["Fail"]);
	await again.click();
	await expect(turns(page)).toHaveCount(2);
	await expect(composer(page)).not.toContainText(reads);
	expect(await ranWith(page, "session-1")).toEqual(["project", "read-only"]);
});

test.describe("a message does not overtake what was chosen before it", () => {
	test("though the first answer to that was lost", async ({ page }) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await field(page).fill("Go on");
		await does(page, (sessions) =>
			sessions.of("session-1").breaks("configureSession"),
		);
		await choose(page, ASK);
		await shows(page, "Ask first");
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-1")).toEqual(["project", "ask"]);
	});

	test("and comes back where that could not be set, which is said once", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await field(page).fill("Go on");
		await does(page, (sessions) =>
			sessions.of("session-1").breaks("configureSession", {
				status: 502,
				code: null,
				detail: "The runtime did not answer.",
				record: null,
			}),
		);
		const sets = await holds(page, "configureSession", "session-1");
		await choose(page, ASK);
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("");
		await sets.goesOn();
		await expect(composer(page)).toContainText(
			"Not sent: Ask first could not be set. The runtime did not answer.",
		);
		await expect(composer(page)).not.toContainText("Not changed");
		await expect(field(page)).toHaveText("Go on");
		await shows(page, "Work in this project");
		expect(await heard(page, "session-1")).toEqual(["Hello"]);
	});

	test("and does not go where the person stops it while that is set", async ({
		page,
	}) => {
		await begun(page);
		await does(page, (sessions) => sessions.of("session-1").end());
		await page.waitForTimeout(200);
		const sets = await holds(page, "configureSession", "session-1");
		await say(page, "Go on");
		await expect(turns(page).last()).toContainText("Starting Codex");
		await sets.isAsked();
		await stop(page).click();
		await expect(field(page)).toHaveText("Go on");
		await sets.goesOn();
		await page.waitForTimeout(500);
		await expect(turns(page)).toHaveCount(1);
		expect(await heard(page, "session-1")).toEqual(["Hello"]);
	});

	test("also where the session was closed before that could be set", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await field(page).fill("Go on");
		await does(page, (sessions) => {
			const one = sessions.of("session-1");
			one.delay = 400;
			one.tells(false);
			one.end();
		});
		await choose(page, READ_ONLY);
		await field(page).press("Enter");
		await page.waitForTimeout(1500);
		await does(page, (sessions) => sessions.of("session-1").tells(true));
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-1")).toEqual(["project", "read-only"]);
		await expect(composer(page)).not.toContainText("Not sent");
	});

	test("and waits where nobody knows whether it was set", async ({ page }) => {
		await begun(page);
		await field(page).fill("Go on");
		await does(page, (sessions) => {
			const one = sessions.of("session-1");
			for (let i = 0; i < 3; i++)
				one.breaks("configureSession", undefined, true);
		});
		const reads = await holds(page, "readSession", "session-1");
		await choose(page, PROJECT);
		await expect(composer(page)).toContainText(
			"Studio does not know whether this was changed",
		);
		await expect(limits(page)).toHaveAccessibleName("Limits: Reading…");
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("Go on");
		await reads.goesOn();
		// It was, as the service says.
		await shows(page, "Work in this project");
		await expect(composer(page)).not.toContainText("does not know");
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-1")).toEqual(["read-only", "project"]);
	});
});

test("what another window sets while the agent works is said, and stands at the message box until the next message", async ({
	page,
}) => {
	const CHANGED =
		"This session was changed elsewhere, from Read only to Work in this project";
	await begun(page);
	await say(page, "Work on it");
	await expect(turns(page).last()).toContainText("sleep");
	const heard = await hears(page);
	await elsewhere(page, { preset: "project" });
	await expect(composer(page)).toContainText(CHANGED);
	await expect(composer(page)).toContainText(
		"From the next turn: Work in this project",
	);
	expect(await heard()).toContain(CHANGED);
	// Set back, it is as the person knew it.
	await elsewhere(page, { preset: "read-only" });
	await expect(composer(page)).not.toContainText("changed elsewhere");
	await elsewhere(page, { preset: "project" });
	await does(page, (sessions) => sessions.of("session-1").finish());
	await expect(turns(page).last()).toContainText("Done");
	await shows(page, "Work in this project");
	await expect(composer(page)).toContainText(CHANGED);
	await say(page, "Go on");
	await expect(turns(page).last()).toContainText("You wrote: Go on");
	await expect(composer(page)).not.toContainText("changed elsewhere");
	// The turns say from where on.
	await expect(panel(page).locator("[data-slot=turn-limits]")).toHaveText(
		"From here on: Work in this project",
	);
});

test("what is chosen here while the agent works is no news, and what a message still goes into is said", async ({
	page,
}) => {
	await open(page);
	await say(page, "Work on it");
	await expect(turns(page)).toContainText("sleep");
	await choose(page, READ_ONLY);
	await expect(composer(page)).toContainText(
		"From the next turn: Read only. What you send now still goes into this turn, with Work in this project.",
	);
	await does(page, (sessions) => sessions.of("session-1").finish());
	await shows(page, "Read only");
	await expect(composer(page)).not.toContainText("still goes into");
	await expect(composer(page)).not.toContainText("changed elsewhere");
	await expect(panel(page).locator("[data-slot=turn-limits]")).toHaveCount(0);
});

test.describe("what another window sets while this one is setting something is said", () => {
	const CHANGED = "This session was changed elsewhere, from Small to Large";
	/** The person chooses Ask first, and before the service has done that another window chooses another model. */
	const both = async (page: Page, refused: boolean) => {
		await begun(page);
		await say(page, "Work on it");
		await expect(turns(page).last()).toContainText("sleep");
		// What this window asks for waits, and what the other one asks for does not.
		await page.evaluate((refused) => {
			const one = window.shellDev?.sessions.of("session-1");
			if (!one) return;
			const set = one.routes.configureSession;
			Object.assign(one.routes, {
				configureSession: async (...asked: Parameters<typeof set>) => {
					Object.assign(one.routes, { configureSession: set });
					await new Promise((go) => {
						Object.assign(window, { goOn: go });
					});
					if (!refused) return set(...asked);
					throw {
						status: 502,
						code: null,
						detail: "It is busy.",
						record: null,
					};
				},
			});
		}, refused);
		await choose(page, ASK);
		await expect(composer(page)).toContainText("From the next turn: Ask first");
		await elsewhere(page, { model: "large" });
		await page.waitForTimeout(300);
		expect(await composer(page).textContent()).not.toContain("elsewhere");
		await page.evaluate(() =>
			(window as unknown as { goOn: () => void }).goOn(),
		);
	};

	test("once that is set", async ({ page }) => {
		await both(page, false);
		await expect(composer(page)).toContainText(CHANGED);
		await expect(composer(page)).toContainText(
			"From the next turn: Ask first, Large",
		);
	});

	test("where that was refused, and by itself", async ({ page }) => {
		await both(page, true);
		await expect(composer(page)).toContainText("Not changed: It is busy.");
		await expect(composer(page)).toContainText(CHANGED);
		await expect(composer(page)).toContainText("From the next turn: Large");
		await expect(composer(page)).not.toContainText("from Ask first");
	});
});

test("what another window sets after a choice that was refused here is said", async ({
	page,
}) => {
	await begun(page);
	await does(page, (sessions) =>
		sessions.of("session-1").breaks("configureSession", {
			status: 502,
			code: null,
			detail: "It is busy.",
			record: null,
		}),
	);
	await choose(page, ASK);
	await expect(composer(page)).toContainText("Not changed: It is busy.");
	await shows(page, "Read only");
	await elsewhere(page, { preset: "project" });
	await comesBack(page);
	await shows(page, "Work in this project");
	await expect(composer(page)).toContainText(
		"This session was changed elsewhere, from Read only to Work in this project",
	);
});

test("a choice that was set though every answer to it was lost is no news, and one that was not is not kept", async ({
	page,
}) => {
	await begun(page);
	const spoken = await hears(page);
	await does(page, (sessions) => {
		for (let i = 0; i < 3; i++)
			sessions.of("session-1").breaks("configureSession", undefined, true);
	});
	await choose(page, PROJECT);
	// Read only was set before the first message, with its start.
	await expect
		.poll(() =>
			page.evaluate(
				() =>
					window.shellDev?.sessions
						.of("session-1")
						.asked.filter(({ route }) => route === "configureSession").length,
			),
		)
		.toBe(3);
	await page.waitForTimeout(200);
	await shows(page, "Work in this project");
	await expect(composer(page)).not.toContainText("does not know");
	await expect(composer(page)).not.toContainText("after all");
	expect((await spoken()).join()).not.toContain("after all");
	await does(page, (sessions) => {
		for (let i = 0; i < 3; i++)
			sessions.of("session-1").breaks("configureSession");
	});
	await choose(page, ASK);
	await expect(composer(page)).toContainText("This has not been changed.");
	await shows(page, "Work in this project");
	await expect(composer(page)).not.toContainText("changed elsewhere");
	expect((await spoken()).join()).not.toContain("changed elsewhere");
});

test("a message whose limits may have been set or not comes back, and says that nobody knows", async ({
	page,
}) => {
	await begun(page);
	await field(page).fill("Go on");
	await does(page, (sessions) => {
		for (let i = 0; i < 3; i++)
			sessions.of("session-1").breaks("configureSession", undefined, true);
	});
	await choose(page, PROJECT);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText(
		"Not sent: Studio does not know whether Work in this project was set. Look at the buttons, and send it again.",
	);
	await expect(field(page)).toHaveText("Go on");
	await shows(page, "Work in this project");
	expect(await heard(page, "session-1")).toEqual(["Hello"]);
});

test.describe("the service refuses a message that would run with something else", () => {
	const OTHER =
		"Not sent: this session was changed elsewhere, from Read only to Work in this project. Send it again if that is right.";

	test("and the person sees that, and sends it as it is now", async ({
		page,
	}) => {
		await begun(page);
		await elsewhere(page, { preset: "project" });
		await say(page, "Go on");
		await expect(composer(page)).toContainText(OTHER);
		await expect(field(page)).toHaveText("Go on");
		await shows(page, "Work in this project");
		// That is said once.
		await expect(composer(page)).not.toContainText("This session was changed");
		await expect(turns(page)).toHaveCount(1);
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-1")).toEqual(["read-only", "project"]);
	});

	test("but not one that joins the turn that runs, whatever the next one gets", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Work on it");
		await expect(turns(page)).toContainText("sleep");
		await choose(page, READ_ONLY);
		await say(page, "Mind the gaps");
		await expect(turns(page)).toContainText("Mind the gaps");
		await expect(turns(page)).toHaveCount(1);
		await expect(composer(page)).not.toContainText("Not sent");
	});

	test("nor one whose turn had just ended: it begins the next, with what the person saw for that", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Work on it");
		await expect(turns(page)).toContainText("sleep");
		await choose(page, READ_ONLY);
		await expect(composer(page)).toContainText("From the next turn: Read only");
		await does(page, (sessions) => {
			const one = sessions.of("session-1");
			one.tells(false);
			one.finish();
		});
		await say(page, "Mind the gaps");
		await expect.poll(() => ranWith(page, "session-1")).toHaveLength(2);
		await does(page, (sessions) => sessions.of("session-1").tells(true));
		await expect(turns(page)).toHaveCount(2);
		expect(await ranWith(page, "session-1")).toEqual(["project", "read-only"]);
		await expect(field(page)).toHaveText("");
	});

	test("and one to a turn that another window has just stopped, which can be sent again when that has ended", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Work on it");
		await expect(turns(page)).toContainText("sleep");
		await choose(page, READ_ONLY);
		await expect(composer(page)).toContainText("From the next turn: Read only");
		await does(page, async (sessions) => {
			const one = sessions.of("session-1");
			one.stopsFor = 1500;
			await one.routes.interruptSession("session-1");
		});
		await say(page, "Do it another way");
		await expect(composer(page)).toContainText("Not sent");
		await expect(field(page)).toHaveText("Do it another way");
		await expect(turns(page)).toContainText("Stopped by you");
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText(
			"You wrote: Do it another way",
		);
		expect(await ranWith(page, "session-1")).toEqual(["project", "read-only"]);
	});

	test("and what the person chooses while it is on its way counts for it", async ({
		page,
	}) => {
		await open(page);
		await does(page, (sessions) => {
			sessions.starts = 600;
		});
		await say(page, "Hello");
		await expect(turns(page)).toContainText("Starting Codex");
		await choose(page, READ_ONLY);
		await expect(turns(page)).toContainText("You wrote: Hello");
		expect(await ranWith(page, "session-1")).toEqual(["read-only"]);
	});
});

test("what another window has chosen is seen when this one comes to the front", async ({
	page,
}) => {
	await begun(page);
	await does(page, (sessions) =>
		sessions
			.of("session-1")
			.routes.configureSession("session-1", { preset: "project" }),
	);
	await comesBack(page);
	await shows(page, "Work in this project");
});

test("a start that nobody knows of is asked for again as it was, whatever was chosen since", async ({
	page,
}) => {
	await open(page);
	await does(page, (sessions) => {
		for (let i = 0; i < 3; i++)
			sessions.breaks("startSession", undefined, true);
	});
	await say(page, "Fold rna-7");
	await expect(composer(page)).toContainText("does not start Codex twice");
	// Nothing was said in it, so it is nowhere to be found.
	await comesBack(page);
	await expect(rows(page)).toHaveCount(0);
	await choose(page, ASK);
	await field(page).press("Enter");
	await expect(turns(page)).toContainText("You wrote: Fold rna-7");
	const starts = await asked(page, "startSession");
	expect(new Set(starts.map(([, body]) => JSON.stringify(body))).size).toBe(1);
	expect(await ranWith(page, "session-1")).toEqual(["ask"]);
	await expect(rows(page)).toHaveCount(1);
});

test("a start that failed is over: the next one is another, with what is chosen by then", async ({
	page,
}) => {
	await open(page);
	await does(page, (sessions) =>
		sessions.breaks("startSession", {
			status: 502,
			code: null,
			detail: "The runtime did not answer.",
			record: null,
		}),
	);
	await say(page, "Fold rna-7");
	await expect(composer(page)).toContainText("Codex did not start");
	await choose(page, ASK);
	await field(page).press("Enter");
	await expect(turns(page)).toContainText("You wrote: Fold rna-7");
	const starts = (await asked(page, "startSession")).map(([, body]) => body);
	expect(starts.map(({ preset }) => preset)).toEqual(["project", "ask"]);
	expect(new Set(starts.map(({ request_id }) => request_id)).size).toBe(2);
});

test("what is chosen for a session that has not begun stays while another one is looked at", async ({
	page,
}) => {
	await open(page, { has: 1 });
	await newSession(page);
	await choose(page, READ_ONLY);
	await row(page, /Is this stem/).click();
	await shows(page, "Work in this project");
	await newSession(page);
	await shows(page, "Read only");
	// It is not in the list for that.
	await expect(rows(page)).toHaveCount(1);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	expect(await ranWith(page, "session-2")).toEqual(["read-only"]);
});

const BUSY = {
	status: 502,
	code: null,
	detail: "It is busy.",
	record: null,
};

test.describe("a message that comes too late for the turn that it was to join", () => {
	/** That turn ends, and no event has told this window so when the person sends the message. */
	const late = async (
		page: Page,
		chosen: RegExp,
		what: "finish" | "end" | "restart",
	) => {
		await say(page, "Work on it");
		await expect(turns(page).last()).toContainText("sleep");
		await choose(page, chosen);
		await expect(composer(page)).toContainText("What you send now still goes");
		await page.evaluate((what) => {
			const one = window.shellDev?.sessions.of("session-1");
			one?.tells(false);
			one?.[what]();
		}, what);
		await say(page, "Go on");
	};
	const tells = (page: Page) =>
		does(page, (sessions) => sessions.of("session-1").tells(true));

	for (const [how, what] of [
		["has ended", "finish"],
		["has ended with its session", "end"],
		["was broken off as the service started again", "restart"],
	] as const)
		test(`does not go under wider limits than the person saw, where that ${how}`, async ({
			page,
		}) => {
			await begun(page);
			await late(page, PROJECT, what);
			await expect(composer(page)).toContainText(
				"Not sent: it came too late for the turn with Read only, and the next one has Work in this project. Send it again if that is right.",
			);
			await expect(field(page)).toHaveText("Go on");
			await tells(page);
			await shows(page, "Work in this project");
			expect(await ranWith(page, "session-1")).toEqual([
				"read-only",
				"read-only",
			]);
			// Now they have seen it.
			await field(page).press("Enter");
			await expect(turns(page).last()).toContainText("You wrote: Go on");
			expect((await ranWith(page, "session-1")).at(-1)).toBe("project");
		});

	test("goes when it is sent again, though nothing has told yet that the turn is over", async ({
		page,
	}) => {
		await begun(page);
		await late(page, PROJECT, "finish");
		await expect(composer(page)).toContainText("Not sent: it came too late");
		await expect(composer(page)).not.toContainText("What you send now still");
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("");
		await expect(composer(page)).not.toContainText("Not sent");
		await tells(page);
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-1")).toEqual([
			"read-only",
			"read-only",
			"project",
		]);
	});

	test("goes without a word under the same limits, with another model", async ({
		page,
	}) => {
		await begun(page);
		await say(page, "Work on it");
		await expect(turns(page).last()).toContainText("sleep");
		await chooseModel(page, "Large");
		await expect(composer(page)).toContainText("From the next turn: Large");
		await page.evaluate(() => {
			const one = window.shellDev?.sessions.of("session-1");
			one?.tells(false);
			one?.finish();
		});
		await say(page, "Go on");
		await expect(field(page)).toHaveText("");
		await tells(page);
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		await expect(composer(page)).not.toContainText("Not sent");
	});

	test("goes without a word under tighter ones", async ({ page }) => {
		await open(page);
		await late(page, READ_ONLY, "finish");
		await tells(page);
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		await expect(composer(page)).not.toContainText("Not sent");
		expect(await ranWith(page, "session-1")).toEqual(["project", "read-only"]);
	});
});

test("what another window chose before it closed the session is said, and is what it goes on with", async ({
	page,
}) => {
	await open(page);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	await elsewhere(page, { preset: "read-only" });
	await shows(page, "Work in this project");
	await does(page, (sessions) => sessions.of("session-1").end());
	await shows(page, "Read only");
	await expect(composer(page)).toContainText(
		"This session was changed elsewhere, from Work in this project to Read only",
	);
	await goesOn(page);
	expect((await ranWith(page, "session-1")).at(-1)).toBe("read-only");
});

test.describe("of two quick choices the first is set and the second is refused", () => {
	for (const [what, second] of [
		["limits", (page: Page) => choose(page, PROJECT)],
		["model", (page: Page) => chooseModel(page, "Large")],
	] as const)
		test(`where the second is of the ${what}: nothing of that came from elsewhere`, async ({
			page,
		}) => {
			await begun(page);
			const spoken = await hears(page);
			// The first waits, and by the time that the second arrives the service is busy.
			await page.evaluate((busy) => {
				const one = window.shellDev?.sessions.of("session-1");
				if (!one) return;
				const set = one.routes.configureSession;
				let times = 0;
				Object.assign(one.routes, {
					configureSession: async (...asked: Parameters<typeof set>) => {
						if (++times > 1) throw busy;
						await new Promise((go) => Object.assign(window, { goOn: go }));
						return set(...asked);
					},
				});
			}, BUSY);
			await choose(page, ASK);
			await second(page);
			await page.evaluate(() =>
				(window as unknown as { goOn: () => void }).goOn(),
			);
			await expect(composer(page)).toContainText("Not changed: It is busy.");
			await shows(page, "Ask first");
			await comesBack(page);
			await page.waitForTimeout(300);
			await expect(composer(page)).not.toContainText("elsewhere");
			expect((await spoken()).join()).not.toContain("elsewhere");
		});

	test("and a message that waited for them names only what was not set", async ({
		page,
	}) => {
		await begun(page);
		await field(page).fill("Go on");
		await page.evaluate((busy) => {
			const one = window.shellDev?.sessions.of("session-1");
			if (!one) return;
			const set = one.routes.configureSession;
			let times = 0;
			Object.assign(one.routes, {
				configureSession: async (...asked: Parameters<typeof set>) => {
					if (++times > 1) throw busy;
					await new Promise((go) => Object.assign(window, { goOn: go }));
					return set(...asked);
				},
			});
		}, BUSY);
		await choose(page, ASK);
		await chooseModel(page, "Large");
		await field(page).press("Enter");
		await page.evaluate(() =>
			(window as unknown as { goOn: () => void }).goOn(),
		);
		await expect(composer(page)).toContainText(
			"Not sent: Large could not be set. It is busy.",
		);
	});
});

/** The first choice waits until the second is made. Then it is set, and its answer is lost; the second goes wrong as this. */
const twice = async (
	page: Page,
	first: RegExp,
	second: RegExp,
	as: typeof BUSY | null,
) => {
	await page.evaluate((as) => {
		const one = window.shellDev?.sessions.of("session-1");
		if (!one) return;
		const set = one.routes.configureSession;
		const lost = { ...as, status: null, code: null, detail: "", record: null };
		let times = 0;
		Object.assign(one.routes, {
			configureSession: async (...asked: Parameters<typeof set>) => {
				if (++times > 3) return set(...asked);
				if (times > 1) throw as ?? lost;
				await new Promise((go) => Object.assign(window, { goOn: go }));
				await set(...asked);
				throw lost;
			},
		});
	}, as);
	await choose(page, first);
	await choose(page, second);
	await page.evaluate(() => (window as unknown as { goOn: () => void }).goOn());
};

test.describe("of two quick choices the first is set, its answer is lost, and the second is not set", () => {
	for (const [what, as] of [
		["where the second never arrives", null],
		["where the second is refused", BUSY],
	] as const)
		test(`${what}: that is said, and not to be from elsewhere`, async ({
			page,
		}) => {
			await begun(page);
			const spoken = await hears(page);
			await twice(page, PROJECT, ASK, as);
			const line =
				"An earlier choice of yours was set instead of the last one, from Read only to Work in this project";
			await expect(composer(page)).toContainText(`${line}.`);
			await shows(page, "Work in this project");
			await expect(composer(page)).not.toContainText("elsewhere");
			await expect(composer(page)).not.toContainText("has not been changed");
			await expect(composer(page)).not.toContainText("does not know");
			await comesBack(page);
			await page.waitForTimeout(300);
			const heard = await spoken();
			expect(heard.filter((words) => words === line)).toHaveLength(1);
			expect(heard.join()).not.toContain("elsewhere");
		});
});

test.describe("whose choice it was is told apart", () => {
	const loses = (page: Page) =>
		page.evaluate(() => {
			for (const _ of "123")
				window.shellDev?.sessions.of("session-1").breaks("configureSession");
		});

	test("where another window chose the model while the answers to the limits were lost", async ({
		page,
	}) => {
		await begun(page);
		await page.evaluate(() => {
			const one = window.shellDev?.sessions.of("session-1");
			if (!one) return;
			const set = one.routes.configureSession;
			let times = 0;
			Object.assign(one.routes, {
				configureSession: async (...asked: Parameters<typeof set>) => {
					await set(...asked);
					if (++times === 1) await set("session-1", { model: "large" });
					throw { status: null, code: null, detail: "", record: null };
				},
			});
		});
		await choose(page, PROJECT);
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Small to Large.",
		);
		await shows(page, "Work in this project");
		await expect(composer(page)).not.toContainText("from Read only");
		await expect(composer(page)).not.toContainText("has not been changed");
	});

	test("where a turn has begun without the choice since: then nobody can tell", async ({
		page,
	}) => {
		await begun(page);
		await loses(page);
		await choose(page, PROJECT);
		await expect(composer(page)).toContainText("This has not been changed.");
		await goesOn(page);
		await elsewhere(page, { preset: "project" });
		await comesBack(page);
		await shows(page, "Work in this project");
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Read only to Work in this project",
		);
		await expect(composer(page)).not.toContainText("after all");
	});

	test("where the service has started again after another window chose the model", async ({
		page,
	}) => {
		await begun(page);
		await elsewhere(page, { model: "large" });
		await does(page, (sessions) => sessions.of("session-1").restart());
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Small to Large.",
		);
		await expect(composer(page)).not.toContainText("has started again");
	});

	test("where another window chose it long after the service had started again", async ({
		page,
	}) => {
		await begun(page);
		await does(page, (sessions) => sessions.of("session-1").restart());
		await goesOn(page);
		await chooseModel(page, "Large");
		await comesBack(page);
		await page.waitForTimeout(200);
		await elsewhere(page, { model: "small" });
		await comesBack(page);
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Large to Small.",
		);
	});

	test("where the message is quicker than the window's next look", async ({
		page,
	}) => {
		await begun(page);
		await loses(page);
		await choose(page, PROJECT);
		await expect(composer(page)).toContainText("This has not been changed.");
		// The first of the three was only slow.
		await elsewhere(page, { preset: "project" });
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"Not sent: what you chose has been set after all, from Read only to Work in this project. Send it again if that is right.",
		);
		await expect(composer(page)).not.toContainText("elsewhere");
		await field(page).press("Enter");
		await expect(turns(page)).toHaveCount(2);
		expect((await ranWith(page, "session-1")).at(-1)).toBe("project");
	});

	test("and what went wrong besides stays", async ({ page }) => {
		await begun(page);
		await say(page, "Work on it");
		await expect(turns(page).last()).toContainText("sleep");
		await loses(page);
		await choose(page, PROJECT);
		await expect(composer(page)).toContainText("This has not been changed.");
		await page.evaluate((busy) => {
			window.shellDev?.sessions
				.of("session-1")
				.breaks("interruptSession", busy);
		}, BUSY);
		await stop(page).click();
		const NOT_STOPPED = "could not stop the turn: It is busy.";
		await expect(composer(page)).toContainText(NOT_STOPPED);
		await elsewhere(page, { preset: "project" });
		await expect(composer(page)).toContainText(
			"What you chose has been set after all",
		);
		await expect(composer(page)).toContainText(NOT_STOPPED);
	});
});

test("a model that was chosen while the agent worked and is lost as the service starts again is not said to be changed elsewhere", async ({
	page,
}) => {
	await begun(page);
	await say(page, "Work on it");
	await expect(turns(page).last()).toContainText("sleep");
	await chooseModel(page, "Large");
	await expect(composer(page)).toContainText("From the next turn: Large");
	await does(page, (sessions) => sessions.of("session-1").restart());
	await expect(composer(page)).toContainText(
		"Studio's service stopped and has started again. The next turn changes from Large to Small.",
	);
	await expect(composer(page)).not.toContainText("elsewhere");
});

test("a choice that arrives after the service was asked about it is said to be the person's own", async ({
	page,
}) => {
	await begun(page);
	await does(page, (sessions) => {
		for (let i = 0; i < 3; i++)
			sessions.of("session-1").breaks("configureSession");
	});
	await choose(page, PROJECT);
	await expect(composer(page)).toContainText("This has not been changed.");
	await shows(page, "Read only");
	// What another window changes meanwhile is told apart from it.
	await elsewhere(page, { model: "large" });
	await comesBack(page);
	await expect(composer(page)).toContainText("elsewhere, from Small to Large");
	// The first of the three was only slow.
	await elsewhere(page, { preset: "project" });
	await comesBack(page);
	await shows(page, "Work in this project");
	await expect(composer(page)).toContainText(
		"What you chose has been set after all, from Read only to Work in this project.",
	);
	await expect(composer(page)).not.toContainText("has not been changed");
	await expect(composer(page)).not.toContainText("elsewhere");
	// And once: what comes after that comes from elsewhere, also where it is the same.
	await elsewhere(page, { preset: "read-only" });
	await comesBack(page);
	await shows(page, "Read only");
	await expect(composer(page)).toContainText(
		"This session was changed elsewhere, from Work in this project to Read only",
	);
	await expect(composer(page)).not.toContainText("has not been changed");
	await elsewhere(page, { preset: "project" });
	await comesBack(page);
	await shows(page, "Work in this project");
	await expect(composer(page)).not.toContainText("after all");
});
