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
const hasModel = (page: Page, name: string) =>
	expect(
		composer(page).getByRole("button", { name: /^Model: / }),
	).toHaveAccessibleName(new RegExp(`^Model: ${name}`));
const chooseModel = async (page: Page, name: string) => {
	await composer(page)
		.getByRole("button", { name: /^Model: / })
		.click();
	await page.getByRole("menuitemradio", { name }).click();
};
/** The limits and the model that the service was told with the last message. */
const wentWith = (page: Page) =>
	page.evaluate(() => {
		const sent = window.shellDev?.sessions
			.of("session-1")
			.asked.filter(({ route }) => route === "sendMessage")
			.map(({ with: [, what] }) => what as { runs_with?: object });
		return sent?.at(-1)?.runs_with;
	});
/** The model that the last turn really had. */
const ranOn = (page: Page, id = "session-1") =>
	page.evaluate(
		(id) =>
			window.shellDev?.sessions
				.of(id)
				.events.flatMap((event) =>
					event.kind === "turn.started" ? [event.data.model] : [],
				)
				.at(-1),
		id,
	);
/** By another window. No event tells of it between two turns. */
const elsewhere = (page: Page, what: ConfigureSession, id = "session-1") =>
	page.evaluate(
		([what, id]) =>
			window.shellDev?.sessions.of(id).routes.configureSession(id, what),
		[what, id] as const,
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
		await open(page);
		await choose(page, READ_ONLY);
		await chooseModel(page, "Large");
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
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
		expect(set).toEqual([{ preset: "read-only", model: "large" }]);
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

	test("nor the model of the last turn, which another window has chosen again", async ({
		page,
	}) => {
		await begun(page);
		await chooseModel(page, "Large");
		await expect
			.poll(() =>
				page.evaluate(() =>
					window.shellDev?.sessions
						.of("session-1")
						.routes.readSession("session-1")
						.then(({ settings }) => settings?.next?.model),
				),
			)
			.toBe("large");
		await does(page, (sessions) => sessions.of("session-1").end());
		await page.waitForTimeout(200);
		await does(page, (sessions) => sessions.of("session-1").resume());
		await elsewhere(page, { model: "small" });
		await does(page, (sessions) => sessions.of("session-1").end());
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"changed elsewhere, from Large to Small",
		);
		await expect(field(page)).toHaveText("Go on");
		await hasModel(page, "Small");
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

	test("and only that part of what was chosen here is let go", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await unheard(page, { model: "large" }, false);
		await choose(page, READ_ONLY);
		await say(page, "Go on");
		await isAsked(page, "from Small to Large");
		await expect(composer(page)).not.toContainText("from Read only");
		await shows(page, "Read only");
		await hasModel(page, "Large");
		await goes(page, "read-only");
		expect(await wentWith(page)).toEqual({
			preset: "read-only",
			model: "large",
		});
	});

	test("and what was chosen here is set in the session that was opened, though the message came back", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await unheard(page, { model: "large" }, false);
		await choose(page, READ_ONLY);
		await say(page, "Go on");
		await isAsked(page, "from Small to Large");
		// Now the limits are chosen there too, and this window only learns of it as it comes to the front.
		await unheard(page, { preset: "ask" });
		await comesBack(page);
		await page.waitForTimeout(300);
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Read only to Ask first",
		);
		await shows(page, "Ask first");
		await goes(page, "ask");
	});

	for (const [when, before] of [
		["that a turn has had", true],
		["that no turn has had yet", false],
	] as const)
		test(`and a model ${when} stays, though the service lost it with the opening`, async ({
			page,
		}) => {
			await open(page);
			if (before) await chooseModel(page, "Large");
			await say(page, "Hello");
			await expect(turns(page)).toContainText("You wrote: Hello");
			await unheard(page, { preset: "read-only" });
			if (!before) await chooseModel(page, "Large");
			await say(page, "Go on");
			await isAsked(page, "from Work in this project to Read only");
			await hasModel(page, "Large");
			await goes(page, "read-only");
			expect(await wentWith(page)).toEqual({
				preset: "read-only",
				model: "large",
			});
			await hasModel(page, "Large");
		});

	test("nor where this window has come to the front meanwhile", async ({
		page,
	}) => {
		await open(page);
		await choose(page, ASK);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (sessions) => sessions.of("session-1").end());
		await choose(page, PROJECT);
		await unheard(page, { preset: "read-only" });
		await comesBack(page);
		await page.waitForTimeout(300);
		await say(page, "Go on");
		await isAsked(page, "from Work in this project to Read only");
		await shows(page, "Read only");
		await goes(page, "read-only");
	});

	for (const isLost of [false, true])
		test(`while an earlier choice of the person's own${isLost ? ", whose answer was lost," : ""} is no reason to refuse the last one`, async ({
			page,
		}) => {
			await open(page);
			await say(page, "Hello");
			await expect(turns(page)).toContainText("You wrote: Hello");
			// The first is set, and the session closes before the second is, which nothing tells.
			await page.evaluate((isLost) => {
				const one = window.shellDev?.sessions.of("session-1");
				if (!one) return;
				const set = one.routes.configureSession;
				let times = 0;
				Object.assign(one.routes, {
					configureSession: async (...asked: Parameters<typeof set>) => {
						if (++times === 1)
							await new Promise((go) => Object.assign(window, { goOn: go }));
						await set(...asked);
						if (times > 1) return;
						one.tells(false);
						one.end();
						if (isLost)
							throw { status: null, code: null, detail: "", record: null };
					},
				});
			}, isLost);
			// The first is tighter: chosen by somebody else it would be a reason.
			await choose(page, READ_ONLY);
			await choose(page, ASK);
			await say(page, "Go on");
			await page.evaluate(() =>
				(window as unknown as { goOn: () => void }).goOn(),
			);
			await expect.poll(() => wentWith(page)).toMatchObject({ preset: "ask" });
			await does(page, (sessions) => sessions.of("session-1").tells(true));
			await expect(turns(page).last()).toContainText("You wrote: Go on");
			await expect(composer(page)).not.toContainText("Not sent");
			expect((await ranWith(page, "session-1")).at(-1)).toBe("ask");
		});

	test("nor in another session that it goes on as, which has tighter ones", async ({
		page,
	}) => {
		await open(page);
		await chooseModel(page, "Large");
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (sessions) => {
			sessions.of("session-1").end();
			sessions.goesOnAsAnother = true;
			// Another window has it open, and has chosen this there.
			sessions.begins = async ({ routes }) => {
				await routes.configureSession("session-2", { preset: "read-only" });
			};
		});
		await page.waitForTimeout(200);
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"Not sent: the session goes on as another one, which has Read only instead of Work in this project. Send it again if that is right.",
		);
		await shows(page, "Read only");
		expect(await ranWith(page, "session-2")).toEqual([]);
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-2")).toEqual(["read-only"]);
		expect(await ranOn(page, "session-2")).toBe("large");
	});

	test("while tighter limits that were chosen here count over looser ones from elsewhere", async ({
		page,
	}) => {
		await open(page);
		await choose(page, ASK);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await unheard(page, { preset: "project" }, false);
		await choose(page, READ_ONLY);
		await goesOn(page);
		await expect(composer(page)).not.toContainText("Not sent");
		await expect(composer(page)).not.toContainText("elsewhere");
		expect((await ranWith(page, "session-1")).at(-1)).toBe("read-only");
	});

	test("and is said once in the panel where the person takes the message back while another session is read that it goes on as", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (sessions) => {
			sessions.of("session-1").end();
			sessions.goesOnAsAnother = true;
			sessions.begins = async ({ routes }) => {
				await routes.configureSession("session-2", { preset: "read-only" });
			};
		});
		await page.waitForTimeout(200);
		const spoken = await hears(page);
		const reads = await holds(page, "readSession");
		await say(page, "Go on");
		await expect(turns(page).last()).toContainText("Starting Codex");
		await page.waitForTimeout(300);
		await stop(page).click();
		await reads.goesOn();
		const line =
			"This session goes on as another one, which has Read only instead of Work in this project";
		await expect(composer(page)).toContainText(line);
		await shows(page, "Read only");
		await page.waitForTimeout(500);
		expect((await spoken()).filter((said) => said === line)).toHaveLength(1);
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-2")).toEqual(["read-only"]);
	});

	test("and is said in the panel where the person takes the message back meanwhile", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await unheard(page, { preset: "read-only" }, false);
		const reads = await holds(page, "readSession");
		await say(page, "Go on");
		await expect(turns(page).last()).toContainText("Starting Codex");
		await page.waitForTimeout(300);
		await stop(page).click();
		await reads.goesOn();
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Work in this project to Read only",
		);
		await expect(field(page)).toHaveText("Go on");
		await shows(page, "Read only");
	});

	test("and by the time that the message is back the buttons show what holds", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await unheard(page, { preset: "read-only" }, false);
		// The panel cannot read it by itself, and tries again only seconds later.
		await cannotBeRead(page, [1]);
		await say(page, "Go on");
		await page.waitForFunction(() =>
			document
				.querySelector("[data-slot=composer]")
				?.textContent?.includes("Not sent"),
		);
		expect(await limits(page).textContent()).toContain("Read only");
		await goes(page, "read-only");
	});

	/** By the other window, while the session is open and this window has something to set. */
	const meanwhile = async (page: Page, what: ConfigureSession) => {
		await elsewhere(page, what);
		// It is told of nothing, and this window comes to the front.
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await page.waitForTimeout(300);
	};

	test("nor by what stayed chosen when a message was refused for the other part", async ({
		page,
	}) => {
		await open(page);
		await choose(page, ASK);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await unheard(page, { model: "large" }, false);
		await choose(page, PROJECT);
		await say(page, "Go on");
		await isAsked(page, "from Small to Large");
		await shows(page, "Work in this project");
		await meanwhile(page, { preset: "read-only" });
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Work in this project to Read only",
		);
		await shows(page, "Read only");
		await goes(page, "read-only");
		expect(await ranOn(page)).toBe("large");
	});

	test("nor by one that waits for the session to be opened, where another window opens it first", async ({
		page,
	}) => {
		await open(page);
		await choose(page, ASK);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (sessions) => sessions.of("session-1").end());
		await page.waitForTimeout(200);
		await choose(page, PROJECT);
		await does(page, async (sessions) => {
			await sessions.routes.resumeSession(1, "session-1", {
				request_id: "other",
			});
		});
		await meanwhile(page, { preset: "read-only" });
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Work in this project to Read only",
		);
		await shows(page, "Read only");
		// Something else that is chosen now does not bring it along.
		await chooseModel(page, "Large");
		await goesOn(page);
		expect((await ranWith(page, "session-1")).at(-1)).toBe("read-only");
		expect(await ranOn(page)).toBe("large");
	});

	test("while a choice that was made after the panel had said it counts over it", async ({
		page,
	}) => {
		await open(page);
		await choose(page, ASK);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (sessions) => sessions.of("session-1").end());
		await page.waitForTimeout(200);
		await chooseModel(page, "Large");
		await unheard(page, { preset: "read-only" });
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Ask first to Read only",
		);
		await choose(page, PROJECT);
		await goesOn(page);
		await expect(composer(page)).not.toContainText("Not sent");
		expect((await ranWith(page, "session-1")).at(-1)).toBe("project");
		expect(await ranOn(page)).toBe("large");
	});

	test("and what is chosen while the session is read is compared with that as well", async ({
		page,
	}) => {
		await open(page);
		await choose(page, ASK);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await unheard(page, { preset: "read-only" }, false);
		const reads = await holds(page, "readSession");
		await say(page, "Go on");
		await expect(turns(page).last()).toContainText("Starting Codex");
		await page.waitForTimeout(300);
		await choose(page, PROJECT);
		await page.waitForTimeout(300);
		await reads.goesOn();
		await isAsked(page, "from Work in this project to Read only");
		await shows(page, "Read only");
		await goes(page, "read-only");
	});

	test("nor the model of another session that it goes on as", async ({
		page,
	}) => {
		await begun(page);
		await does(page, (sessions) => {
			sessions.of("session-1").end();
			sessions.goesOnAsAnother = true;
			sessions.begins = async ({ routes }) => {
				await routes.configureSession("session-2", { model: "large" });
			};
		});
		await page.waitForTimeout(200);
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"Not sent: the session goes on as another one, which has Large instead of Small. Send it again if that is right.",
		);
		await expect(composer(page)).not.toContainText("changed elsewhere");
		await shows(page, "Read only");
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-2")).toEqual(["read-only"]);
		expect(await ranOn(page, "session-2")).toBe("large");
	});

	// "Read only" is also what the button falls back to where nothing is known: the last one tells that apart.
	for (const [times, first, label, ran] of [
		[1, READ_ONLY, "Read only", "read-only"],
		[4, READ_ONLY, "Read only", "read-only"],
		[4, ASK, "Ask first", "ask"],
	] as const)
		test(`nor are limits made wider where it goes on as another one that could not be read ${times === 1 ? "once" : `${times} times`}: ${label}`, async ({
			page,
		}) => {
			await open(page);
			await choose(page, first);
			await say(page, "Hello");
			await expect(turns(page)).toContainText("You wrote: Hello");
			await page.evaluate((times) => {
				const { sessions } = window.shellDev ?? {};
				if (!sessions) return;
				sessions.of("session-1").end();
				sessions.goesOnAsAnother = true;
				sessions.begins = (one) => {
					for (let n = 0; n < times; n++)
						one.breaks("readSession", {
							status: 500,
							code: null,
							detail: "It broke.",
							record: null,
						});
				};
			}, times);
			await page.waitForTimeout(200);
			await say(page, "Go on");
			await expect(async () => {
				await expect(composer(page)).not.toContainText("changed elsewhere");
				await shows(page, label);
				await field(page).press("Enter");
				await expect(turns(page).last()).toContainText("You wrote: Go on", {
					timeout: 500,
				});
			}).toPass();
			expect(await ranWith(page, "session-2")).toEqual([ran]);
			await expect(composer(page)).not.toContainText("changed elsewhere");
		});

	/** These readings fail: the first is the panel's own, the second the message's, and the next one does not. */
	const cannotBeRead = (page: Page, which = [1, 2]) =>
		page.evaluate((which) => {
			const one = window.shellDev?.sessions.of("session-1");
			if (!one) return;
			const read = one.routes.readSession;
			let times = 0;
			Object.assign(one.routes, {
				readSession: async (id: string) => {
					if (!which.includes(++times)) return read(id);
					const why = { code: null, detail: "It broke.", record: null };
					throw { status: 500, ...why };
				},
			});
		}, which);
	const NOT_READ =
		"Not sent: Studio could not read what this session goes on with. It broke.";

	for (const hasRun of [true, false])
		test(`and where only the message cannot read that, the next one asks first, and a model that ${hasRun ? "a turn has" : "no turn has yet"} had stays`, async ({
			page,
		}) => {
			await open(page);
			if (hasRun) await chooseModel(page, "Large");
			await say(page, "Hello");
			await expect(turns(page)).toContainText("You wrote: Hello");
			if (!hasRun) await chooseModel(page, "Large");
			await hasModel(page, "Large");
			await page.waitForTimeout(200);
			await does(page, (sessions) => sessions.of("session-1").end());
			await page.waitForTimeout(200);
			await cannotBeRead(page, [2]);
			await say(page, "Go on");
			await expect(composer(page)).toContainText(NOT_READ);
			// Nobody is quicker than the panel, which has the session open by then.
			await page.waitForTimeout(300);
			await hasModel(page, "Large");
			await goes(page, "project");
			expect(await wentWith(page)).toEqual({
				preset: "project",
				model: "large",
			});
			expect(await ranOn(page)).toBe("large");
		});

	for (const [by, which] of [
		["at first", [1, 2]],
		["by the message alone", [2]],
	] as const)
		test(`nor another model, where that could not be read ${by}`, async ({
			page,
		}) => {
			await open(page);
			await chooseModel(page, "Large");
			await say(page, "Hello");
			await expect(turns(page)).toContainText("You wrote: Hello");
			await unheard(page, { model: "third" }, false);
			await cannotBeRead(page, [...which]);
			await say(page, "Go on");
			await expect(composer(page)).toContainText(NOT_READ);
			// It is read once more at once, and the panel says it.
			await expect(composer(page)).toContainText(
				"This session was changed elsewhere, from Large to third",
			);
			// Neither is it by what is chosen now.
			await choose(page, READ_ONLY);
			await shows(page, "Read only");
			await goes(page, "read-only");
			expect(await wentWith(page)).toEqual({
				preset: "read-only",
				model: "third",
			});
			expect(await ranOn(page)).toBe("third");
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
	const has = page.getByRole("menuitemradio", { checked: true });
	const reading = page
		.getByRole("menu")
		.getByText("Studio is reading what this session has.");
	await expect(has).toHaveCount(0);
	await expect(reading).toBeVisible();
	// The menu that waits for it stands open, and has it as soon as it has come.
	await reads.goesOn();
	await expect(has).toHaveAccessibleName(/^Read only/);
	await expect(reading).toHaveCount(0);
	await page.keyboard.press("Escape");
	await shows(page, "Read only");
	await field(page).press("Enter");
	await expect(turns(page)).toHaveCount(2);
	expect((await ranWith(page, "session-1")).at(-1)).toBe("read-only");
});

for (const [is, has, line, label] of [
	[
		"tighter ones",
		"read-only",
		"This session has Read only instead of Ask first. Choose again if that is not right",
		"Read only",
	],
	["looser ones", "project", undefined, "Ask first"],
] as const)
	test(`limits that are chosen before it is known what the session has undo no ${is} without a word`, async ({
		page,
	}) => {
		await open(page, { has: 1 });
		await elsewhere(page, { preset: has });
		const reads = await holds(page, "readSession", "session-1");
		await row(page, /Is this stem/).click();
		await expect(limits(page)).toHaveAccessibleName("Limits: Reading…");
		await choose(page, ASK);
		await reads.goesOn();
		if (line) await expect(composer(page)).toContainText(line);
		await shows(page, label);
		await page.waitForTimeout(300);
		await expect(composer(page)).not.toContainText("elsewhere");
		if (!line)
			await expect(composer(page)).not.toContainText("This session has");
		// The person has seen it now, and what they choose holds.
		if (line) {
			await choose(page, ASK);
			await expect(composer(page)).not.toContainText("This session has");
		}
		await goesOn(page);
		expect((await ranWith(page, "session-1")).at(-1)).toBe("ask");
	});

test("and a model that is chosen before that counts, for it undoes nothing that the person was shown", async ({
	page,
}) => {
	await open(page, { has: 1 });
	await elsewhere(page, { model: "third" });
	const reads = await holds(page, "readSession", "session-1");
	await row(page, /Is this stem/).click();
	await expect(limits(page)).toHaveAccessibleName("Limits: Reading…");
	await chooseModel(page, "Large");
	await reads.goesOn();
	await hasModel(page, "Large");
	await page.waitForTimeout(300);
	await expect(composer(page)).not.toContainText("This session has");
	await goesOn(page);
	expect(await ranOn(page)).toBe("large");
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
		await chooseModel(page, "Large");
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
			one.stopsLate = true;
			await one.routes.interruptSession("session-1");
		});
		await say(page, "Do it another way");
		await expect(composer(page)).toContainText("Not sent");
		await expect(field(page)).toHaveText("Do it another way");
		await does(page, (sessions) => sessions.of("session-1").stops());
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

test("a choice that was set instead of the last one is said, also where the last one was never asked for", async ({
	page,
}) => {
	await open(page);
	await choose(page, ASK);
	await say(page, "Hello");
	await expect(turns(page)).toContainText("You wrote: Hello");
	const spoken = await hears(page);
	// It is set at once, every answer is lost, and the last one waits until something else has been chosen.
	await page.evaluate(() => {
		const one = window.shellDev?.sessions.of("session-1");
		if (!one) return;
		const set = one.routes.configureSession;
		let times = 0;
		Object.assign(one.routes, {
			configureSession: async (...asked: Parameters<typeof set>) => {
				if (++times > 3) return set(...asked);
				await set(...asked);
				if (times === 3)
					await new Promise((go) => Object.assign(window, { goOn: go }));
				throw { status: null, code: null, detail: "", record: null };
			},
		});
	});
	await choose(page, PROJECT);
	await page.waitForFunction(() => "goOn" in window);
	await choose(page, READ_ONLY);
	await page.evaluate(() => (window as unknown as { goOn: () => void }).goOn());
	const line =
		"An earlier choice of yours was set instead of the last one, from Ask first to Work in this project";
	await expect(composer(page)).toContainText(`${line}.`);
	await shows(page, "Work in this project");
	await expect(composer(page)).not.toContainText("elsewhere");
	expect((await spoken()).join()).toContain(line);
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
	// The button says it before the service has it.
	await expect
		.poll(() =>
			page.evaluate(
				() => window.shellDev?.sessions.of("session-1").events.at(-1)?.kind,
			),
		)
		.toBe("session.configured");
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

test.describe("what is chosen in an open session holds at once, or the panel says that it does not", () => {
	/** Another window has the agent work, and nobody asks this one. */
	const theirs = async (page: Page, id = "session-1") => {
		await page.evaluate(
			(id) =>
				window.shellDev?.sessions.of(id).routes.sendMessage(id, {
					message_id: crypto.randomUUID(),
					text: "Work on it",
				}),
			id,
		);
		await expect(turns(page).last()).toContainText("sleep");
		return (await ranWith(page, id)).at(-1);
	};
	const opensElsewhere = (page: Page, what?: ConfigureSession) =>
		page.evaluate(async (what) => {
			const { sessions } = window.shellDev ?? {};
			await sessions?.routes.resumeSession(1, "session-1", {
				request_id: "other",
			});
			if (what)
				await sessions
					?.of("session-1")
					.routes.configureSession("session-1", what);
		}, what);
	/** This often it cannot be read what the session has. */
	const failsToRead = (page: Page, times: number) =>
		page.evaluate((times) => {
			const one = window.shellDev?.sessions.of("session-1");
			for (let n = 0; n < times; n++)
				one?.breaks("readSession", {
					status: 500,
					code: null,
					detail: "It broke.",
					record: null,
				});
		}, times);
	/** From now on it cannot be read what any session has, until the answer of this is called. */
	const cannotRead = async (page: Page) => {
		const broken = await page.evaluateHandle(() => {
			const { sessions } = window.shellDev ?? {};
			if (!sessions) throw new Error("no service is pretended here");
			const { routes } = sessions;
			const { readSession } = routes;
			const why = { code: null, detail: "It broke.", record: null };
			Object.assign(routes, {
				readSession: async () => {
					throw { status: 500, ...why };
				},
			});
			return { routes, readSession };
		});
		return () =>
			broken.evaluate(
				({ routes, readSession }) =>
					void Object.assign(routes, { readSession }),
			);
	};
	/** The service has it by now that the next turn runs with this. */
	const isSet = (page: Page, preset: string, id = "session-1") =>
		expect
			.poll(() =>
				page.evaluate(async (id) => {
					const one = await window.shellDev?.sessions
						.of(id)
						.routes.readSession(id);
					const { now, next } = one?.settings ?? {};
					return next?.preset ?? now?.preset;
				}, id),
			)
			.toBe(preset);
	const closed = async (page: Page, first: RegExp) => {
		await open(page);
		await choose(page, first);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (sessions) => sessions.of("session-1").end());
		await page.waitForTimeout(200);
	};

	test("also after a message that came back for something else", async ({
		page,
	}) => {
		await closed(page, PROJECT);
		await chooseModel(page, "Large");
		await opensElsewhere(page, { preset: "ask" });
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"Not sent: this session was changed elsewhere, from Work in this project to Ask first. Send it again if that is right.",
		);
		await choose(page, READ_ONLY);
		await expect(limits(page)).toHaveAccessibleName(/^Limits: Read only/);
		await isSet(page, "read-only");
		expect(await theirs(page)).toBe("read-only");
		// And the model, which nobody else has chosen, was set with the opening.
		expect(await ranOn(page)).toBe("large");
	});

	test("also where it was chosen before another window opened the session", async ({
		page,
	}) => {
		await closed(page, PROJECT);
		await choose(page, READ_ONLY);
		await opensElsewhere(page);
		await comesBack(page);
		await isSet(page, "read-only");
		await shows(page, "Read only");
		await expect(composer(page)).not.toContainText("elsewhere");
		expect(await theirs(page)).toBe("read-only");
	});

	test("it says so where it cannot be read what the session has, and “Stop the turn and apply now” tries again", async ({
		page,
	}) => {
		await closed(page, PROJECT);
		await opensElsewhere(page);
		const canRead = await cannotRead(page);
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"Not sent: Studio could not read what this session goes on with. It broke.",
		);
		// Nothing was chosen, and still the button may be wrong.
		await expect(composer(page)).toContainText(
			"This session may have other limits than the button shows. Studio tries again before your next message.",
		);
		await expect(composer(page)).not.toContainText("not set yet");
		await choose(page, READ_ONLY);
		await expect(composer(page)).not.toContainText("may have other limits");
		await expect(composer(page)).toContainText(
			"What you chose is not set yet. Studio tries again before your next message.",
		);
		await shows(page, "Read only");
		// The other window is not held up by that.
		expect(await theirs(page)).toBe("project");
		await expect(composer(page)).toContainText("not set yet");
		await canRead();
		await composer(page)
			.getByRole("button", { name: "Stop the turn and apply now" })
			.click();
		await expect(turns(page).last()).toContainText("stopped");
		await expect(composer(page)).not.toContainText("not set yet");
		// These words were never in the turn that was stopped.
		await expect(composer(page)).toContainText(
			"Not sent: Studio could not read what this session goes on with. It broke.",
		);
		expect(await theirs(page)).toBe("read-only");
	});

	test("and why, where no message has come back for the same", async ({
		page,
	}) => {
		await closed(page, PROJECT);
		await opensElsewhere(page);
		const canRead = await cannotRead(page);
		await say(page, "Go on");
		await expect(composer(page)).toContainText("Not sent: Studio could not");
		await expect(composer(page)).toContainText("may have other limits");
		await field(page).fill("");
		await choose(page, READ_ONLY);
		await expect(composer(page)).toContainText(
			"Not set yet: Studio could not read what this session goes on with. It broke. Studio tries again before your next message.",
		);
		await shows(page, "Read only");
		await canRead();
		await goesOn(page);
		expect((await ranWith(page, "session-1")).at(-1)).toBe("read-only");
	});

	test("and a choice that was made for a message that then could not go is not set yet either, and it says so", async ({
		page,
	}) => {
		await closed(page, PROJECT);
		await choose(page, READ_ONLY);
		await opensElsewhere(page);
		const canRead = await cannotRead(page);
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"What you chose is not set yet. Studio tries again before your next message.",
		);
		await canRead();
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		await expect(composer(page)).not.toContainText("not set yet");
		expect((await ranWith(page, "session-1")).at(-1)).toBe("read-only");
	});

	for (const [how, fails] of [
		["slowly", 0],
		["and that failed once", 1],
	] as const)
		test(`one that is made while the buttons are read again ${how} undoes no tighter limits from elsewhere`, async ({
			page,
		}) => {
			await open(page);
			await choose(page, ASK);
			await say(page, "Hello");
			await expect(turns(page)).toContainText("You wrote: Hello");
			await elsewhere(page, { preset: "read-only" });
			const reads = await holds(page, "readSession");
			await say(page, "Go on");
			await expect(limits(page)).toHaveAccessibleName("Limits: Reading…");
			await choose(page, PROJECT);
			await page.waitForTimeout(200);
			await reads.goesOn();
			if (fails) await failsToRead(page, fails);
			await shows(page, "Read only");
			await expect(composer(page)).toContainText(
				"this session was changed elsewhere, from Work in this project to Read only",
			);
			expect(await theirs(page)).toBe("read-only");
		});

	/** Each reading of the session waits until it is let go on: `next` waits for one and lets it, and `ends` lets all of them. */
	const reads = async (page: Page) => {
		await page.evaluate(() => {
			const one = window.shellDev?.sessions.of("session-1");
			if (!one) return;
			const read = one.routes.readSession;
			const waits: (() => void)[] = [];
			let isOver = false;
			Object.assign(window, {
				waiting: () => waits.length,
				letsGo: (all: boolean) => {
					isOver ||= all;
					for (const go of waits.splice(0)) go();
				},
			});
			Object.assign(one.routes, {
				readSession: async (id: string) => {
					if (!isOver) await new Promise<void>((go) => waits.push(go));
					return read(id);
				},
			});
		});
		const waits = () =>
			page.waitForFunction(
				() => (window as unknown as { waiting: () => number }).waiting() > 0,
			);
		const letsGo = (all: boolean) =>
			page.evaluate(
				(all) =>
					(window as unknown as { letsGo: (all: boolean) => void }).letsGo(all),
				all,
			);
		return {
			waits,
			next: () => waits().then(() => letsGo(false)),
			ends: () => letsGo(true),
		};
	};

	test("a message that goes out while the panel looks is held against the session as well, and that is said once", async ({
		page,
	}) => {
		await closed(page, ASK);
		await choose(page, PROJECT);
		await opensElsewhere(page);
		const { waits, next, ends } = await reads(page);
		await comesBack(page);
		// The panel's own, which finds that it is open, and then the one for what was chosen.
		await next();
		await waits();
		await elsewhere(page, { preset: "read-only" });
		const spoken = await hears(page);
		await say(page, "Go on");
		await page.waitForTimeout(200);
		await ends();
		await expect(composer(page)).toContainText(
			"Not sent: this session was changed elsewhere, from Work in this project to Read only",
		);
		await page.waitForTimeout(500);
		await shows(page, "Read only");
		expect(
			(await spoken()).filter((said) => said.includes("changed elsewhere")),
		).toHaveLength(1);
		expect(await theirs(page)).toBe("read-only");
	});

	test("one that is made while the panel is about to say what somebody else has chosen does not undo that", async ({
		page,
	}) => {
		await closed(page, READ_ONLY);
		await choose(page, PROJECT);
		await opensElsewhere(page);
		const { waits, next, ends } = await reads(page);
		await comesBack(page);
		await next();
		await waits();
		await elsewhere(page, { preset: "ask" });
		await next();
		// The buttons are read once more, for they do not show it yet.
		await waits();
		await chooseModel(page, "Large");
		await choose(page, PROJECT);
		await ends();
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Work in this project to Ask first",
		);
		await shows(page, "Ask first");
		expect(await theirs(page)).toBe("ask");
		expect(await ranOn(page)).toBe("large");
	});

	test("of two that are made while the session is read, both are set", async ({
		page,
	}) => {
		await closed(page, PROJECT);
		await chooseModel(page, "Large");
		const reads = await holds(page, "readSession");
		await opensElsewhere(page);
		await comesBack(page);
		await choose(page, ASK);
		await choose(page, READ_ONLY);
		await reads.goesOn();
		await isSet(page, "read-only");
		await expect(composer(page)).not.toContainText("elsewhere");
		expect(await theirs(page)).toBe("read-only");
		expect(await ranOn(page)).toBe("large");
	});

	test("and where the service refuses the last of them, that is said", async ({
		page,
	}) => {
		await closed(page, PROJECT);
		await opensElsewhere(page);
		const canRead = await cannotRead(page);
		await say(page, "Go on");
		await expect(composer(page)).toContainText("Not sent: Studio could not");
		await expect(composer(page)).toContainText("may have other limits");
		await canRead();
		const reads = await holds(page, "readSession", "session-1");
		await page.evaluate((busy) => {
			const one = window.shellDev?.sessions.of("session-1");
			for (const _ of "12") one?.breaks("configureSession", busy);
		}, BUSY);
		await choose(page, ASK);
		await choose(page, READ_ONLY);
		await page.waitForTimeout(200);
		await reads.goesOn();
		await expect(composer(page)).toContainText("Not changed: It is busy.");
		await shows(page, "Work in this project");
	});

	/** It is sent, and taken back while the session is opened or read for it: that goes on once `goesOn` lets it. */
	const takenBack = async (
		page: Page,
		at: "resumeSession" | "readSession",
		during?: () => Promise<unknown>,
	) => {
		const held = await holds(page, at);
		await say(page, "Go on");
		await expect(turns(page).last()).toContainText("Starting Codex");
		await page.waitForTimeout(300);
		await stop(page).click();
		await expect(field(page)).toHaveText("Go on");
		await during?.();
		await page.waitForTimeout(100);
		await held.goesOn();
		await page.waitForTimeout(500);
	};

	for (const at of ["resumeSession", "readSession"] as const)
		for (const [where, prepares, id] of [
			["", async () => {}, "session-1"],
			[
				" in another session that it goes on as",
				(page: Page) =>
					does(page, (sessions) => {
						sessions.goesOnAsAnother = true;
					}),
				"session-2",
			],
			[
				", also where another window has made the limits wider",
				(page: Page) => opensElsewhere(page, { preset: "project" }),
				"session-1",
			],
		] as const)
			test(`what is chosen after a message was taken back counts, and not what the message had${where} (${at})`, async ({
				page,
			}) => {
				await closed(page, ASK);
				await choose(page, PROJECT);
				await chooseModel(page, "Large");
				await prepares(page);
				await takenBack(page, at, async () => {
					await choose(page, READ_ONLY);
					await chooseModel(page, "Small");
				});
				await isSet(page, "read-only", id);
				await shows(page, "Read only");
				await expect(composer(page)).not.toContainText("elsewhere");
				await expect(composer(page)).not.toContainText("another one");
				expect(await theirs(page, id)).toBe("read-only");
				expect(await ranOn(page, id)).toBe("small");
			});

	test("and tighter limits from elsewhere that the panel has not shown yet count over it", async ({
		page,
	}) => {
		await closed(page, ASK);
		await opensElsewhere(page, { preset: "read-only" });
		await takenBack(page, "readSession", () => choose(page, PROJECT));
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Work in this project to Read only",
		);
		await shows(page, "Read only");
		expect(await theirs(page)).toBe("read-only");
	});

	test("while it counts over those that the panel has shown, and is not said to be somebody else's", async ({
		page,
	}) => {
		await closed(page, ASK);
		await opensElsewhere(page, { preset: "read-only" });
		await takenBack(page, "resumeSession", async () => {
			await comesBack(page);
			await expect(composer(page)).toContainText(
				"This session was changed elsewhere, from Ask first to Read only",
			);
			await choose(page, PROJECT);
		});
		await isSet(page, "project");
		await shows(page, "Work in this project");
		await expect(composer(page)).not.toContainText("elsewhere");
		expect(await theirs(page)).toBe("project");
	});

	for (const at of ["resumeSession", "readSession"] as const)
		test(`what somebody else has chosen is announced once where the message is taken back (${at})`, async ({
			page,
		}) => {
			await closed(page, ASK);
			await opensElsewhere(page, { preset: "read-only" });
			const spoken = await hears(page);
			await takenBack(page, at);
			const line =
				"This session was changed elsewhere, from Ask first to Read only";
			await expect(composer(page)).toContainText(line);
			await page.waitForTimeout(500);
			expect(
				(await spoken()).filter((said) => said.includes("changed elsewhere")),
			).toEqual([line]);
		});

	for (const at of ["resumeSession", "readSession"] as const)
		test(`the model that the session had stays where a message is taken back (${at})`, async ({
			page,
		}) => {
			await open(page);
			await chooseModel(page, "Large");
			await say(page, "Hello");
			await expect(turns(page)).toContainText("You wrote: Hello");
			await does(page, (sessions) => sessions.of("session-1").end());
			await page.waitForTimeout(200);
			await takenBack(page, at);
			await hasModel(page, "Large");
			await field(page).press("Enter");
			await expect(turns(page).last()).toContainText("You wrote: Go on");
			expect(await ranOn(page)).toBe("large");
		});

	test("and one that the runtime does not list any more is said to be that, and the message goes without it", async ({
		page,
	}) => {
		await open(page);
		await chooseModel(page, "Large");
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (sessions) => {
			const one = sessions.of("session-1");
			one.end();
			one.unlisted = "large";
		});
		await page.waitForTimeout(200);
		await say(page, "Go on");
		await expect(composer(page)).toContainText(
			"Not sent: Large could not be set. The runtime does not list the model large. Choose one that it lists.",
		);
		await expect(field(page)).toHaveText("Go on");
		await hasModel(page, "Small");
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
	});

	test("nothing is shown of another session that it goes on as before that has been read, and what differs there is said", async ({
		page,
	}) => {
		await closed(page, READ_ONLY);
		await does(page, (sessions) => {
			sessions.goesOnAsAnother = true;
		});
		const canRead = await cannotRead(page);
		await takenBack(page, "resumeSession");
		await expect(limits(page)).toHaveAccessibleName("Limits: Reading…");
		await canRead();
		await comesBack(page);
		await expect(composer(page)).toContainText(
			"This session goes on as another one, which has Work in this project instead of Read only",
		);
		await shows(page, "Work in this project");
	});

	test("and a message that is sent again meanwhile waits in the box, and nothing is said to have changed", async ({
		page,
	}) => {
		await closed(page, ASK);
		await does(page, (sessions) => {
			sessions.goesOnAsAnother = true;
			sessions.begins = async ({ routes }) => {
				await routes.configureSession("session-2", { preset: "ask" });
			};
		});
		const spoken = await hears(page);
		await takenBack(page, "readSession", async () => {
			await expect(limits(page)).toHaveAccessibleName("Limits: Reading…");
			await field(page).press("Enter");
			await page.waitForTimeout(100);
			await expect(field(page)).toHaveText("Go on");
		});
		await shows(page, "Ask first");
		await field(page).press("Enter");
		await expect(turns(page).last()).toContainText("You wrote: Go on");
		expect(await ranWith(page, "session-2")).toEqual(["ask"]);
		expect((await spoken()).join()).not.toMatch(/elsewhere|another one/);
	});

	for (const isAnother of [false, true])
		test(`that the button may be wrong is announced once, however often it cannot be read${isAnother ? ", also of another session" : ""}`, async ({
			page,
		}) => {
			await closed(page, ASK);
			if (isAnother)
				await does(page, (sessions) => {
					sessions.goesOnAsAnother = true;
				});
			else await opensElsewhere(page);
			const spoken = await hears(page);
			await cannotRead(page);
			await say(page, "Go on");
			await expect(composer(page)).toContainText(
				"Not sent: Studio could not read what this session goes on with.",
			);
			// Of another session no limits are shown yet that could be wrong.
			await expect(composer(page)).toContainText(
				isAnother ? "Studio is reading this session" : "may have other limits",
			);
			for (const _ of "123") {
				await comesBack(page);
				await page.waitForTimeout(200);
			}
			const said = (await spoken()).join("\n");
			expect(said.split("could not read what")).toHaveLength(2);
			expect(said.split("may have other limits")).toHaveLength(
				isAnother ? 1 : 2,
			);
			if (isAnother)
				await expect(composer(page)).not.toContainText("Studio tries again");
		});

	test("that it is not set yet stands there until it is", async ({ page }) => {
		await closed(page, ASK);
		await opensElsewhere(page, { model: "large" });
		const canRead = await cannotRead(page);
		await say(page, "Go on");
		await expect(composer(page)).toContainText("Not sent: Studio could not");
		await expect(composer(page)).toContainText("may have other limits");
		await choose(page, READ_ONLY);
		await expect(composer(page)).toContainText("not set yet");
		await canRead();
		await comesBack(page);
		await expect(composer(page)).not.toContainText("not set yet");
		await shows(page, "Read only");
		expect(await theirs(page)).toBe("read-only");
	});

	test("limits that were made wider elsewhere are said, also where they could not be read at first and nobody chose here", async ({
		page,
	}) => {
		await closed(page, READ_ONLY);
		await opensElsewhere(page, { preset: "project" });
		const canRead = await cannotRead(page);
		await say(page, "Go on");
		await expect(composer(page)).toContainText("Not sent: Studio could not");
		await expect(composer(page)).toContainText(
			"This session may have other limits than the button shows.",
		);
		await canRead();
		await comesBack(page);
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Read only to Work in this project",
		);
		await shows(page, "Work in this project");
		await expect(composer(page)).not.toContainText("may have other limits");
	});

	test("a session that goes on as another one can be changed elsewhere later, as any other", async ({
		page,
	}) => {
		await closed(page, ASK);
		await does(page, (sessions) => {
			sessions.goesOnAsAnother = true;
		});
		await goesOn(page, 1);
		await elsewhere(page, { preset: "read-only" }, "session-2");
		await comesBack(page);
		await expect(composer(page)).toContainText(
			"This session was changed elsewhere, from Ask first to Read only",
		);
		await expect(composer(page)).not.toContainText("another one");
	});

	test("also where the first message there was taken back, and what was chosen for it is no news", async ({
		page,
	}) => {
		await closed(page, ASK);
		await does(page, (sessions) => {
			sessions.goesOnAsAnother = true;
			// It has the same already.
			sessions.begins = async ({ routes }) => {
				await routes.configureSession("session-2", { preset: "read-only" });
			};
		});
		await choose(page, READ_ONLY);
		const spoken = await hears(page);
		await takenBack(page, "resumeSession");
		await isSet(page, "read-only", "session-2");
		await shows(page, "Read only");
		expect((await spoken()).join()).not.toContain("another one");
		// Closed and opened once more it is the same, and what was chosen there meanwhile is not undone.
		await does(page, async (sessions) => {
			sessions.goesOnAsAnother = false;
			sessions.of("session-2").end();
		});
		await page.waitForTimeout(200);
		await chooseModel(page, "Large");
		await does(page, async ({ routes }) => {
			await routes.resumeSession(1, "session-2", { request_id: "other" });
			await routes.configureSession("session-2", { preset: "ask" });
		});
		await field(page).press("Enter");
		await expect(composer(page)).toContainText(
			"Not sent: this session was changed elsewhere, from Read only to Ask first. Send it again if that is right.",
		);
	});

	test("nor is it another one for ever, where nothing was chosen for a message that was taken back", async ({
		page,
	}) => {
		await closed(page, ASK);
		await does(page, (sessions) => {
			sessions.goesOnAsAnother = true;
			sessions.begins = async ({ routes }) => {
				await routes.configureSession("session-2", { preset: "ask" });
			};
		});
		await takenBack(page, "resumeSession");
		await does(page, async (sessions) => {
			sessions.goesOnAsAnother = false;
			sessions.of("session-2").end();
		});
		await page.waitForTimeout(200);
		await chooseModel(page, "Large");
		await does(page, async ({ routes }) => {
			await routes.resumeSession(1, "session-2", { request_id: "other" });
			await routes.configureSession("session-2", { preset: "project" });
		});
		await field(page).press("Enter");
		await expect(composer(page)).toContainText(
			"Not sent: this session was changed elsewhere, from Ask first to Work in this project. Send it again if that is right.",
		);
	});

	test("a session that goes on as another one was not changed elsewhere, also where that was read late", async ({
		page,
	}) => {
		await open(page);
		await choose(page, ASK);
		await say(page, "Hello");
		await expect(turns(page)).toContainText("You wrote: Hello");
		await does(page, (sessions) => {
			sessions.of("session-1").end();
			sessions.goesOnAsAnother = true;
			sessions.begins = async ({ routes }) => {
				await routes.configureSession("session-2", { preset: "read-only" });
			};
		});
		await page.waitForTimeout(200);
		const spoken = await hears(page);
		const canRead = await cannotRead(page);
		await say(page, "Go on");
		await expect(composer(page)).toContainText("Not sent: Studio could not");
		await canRead();
		await expect(async () => {
			await page.waitForTimeout(300);
			await field(page).press("Enter");
			await expect(turns(page).last()).toContainText("You wrote: Go on", {
				timeout: 500,
			});
		}).toPass();
		expect((await spoken()).join()).toContain(
			"goes on as another one, which has Read only instead of Ask first",
		);
		expect(await ranWith(page, "session-2")).toEqual(["read-only"]);
		await expect(composer(page)).not.toContainText("changed elsewhere");
		expect((await spoken()).join()).not.toContain("elsewhere");
	});
});
