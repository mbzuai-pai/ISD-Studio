// A project's sessions in the window (`src/workspace/agent/sessions.ts`, `AgentSessions.tsx`, `SessionViews.tsx`): one begins with its
// first message, several are open at once, and what is missing to begin one is said with the step that helps. The service is
// pretended (`src/workspace/dev/sessionsStandIn.ts`).
import { expect, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";
import { card, composer, field, hears, turns } from "./live-panel";
import {
	asked,
	choose,
	does,
	first,
	head,
	heard,
	missing,
	newSession,
	open,
	row,
	rows,
	said,
	say,
	send,
	stop,
} from "./sessions-page";
import { choose as inMenu, openShell } from "./shell-page";

test.use({ baseURL: DEV });

// With "@" the box draws itself when the caret moves, and has to have the new text then.
for (const refers of [undefined, "ready"] as const)
	test(`what is written in the middle of a message stands there${refers ? ', also where "@" finds something' : ""}`, async ({
		page,
	}) => {
		await open(page, { has: 3, refers });
		const box = field(page);
		await row(page, /^Why did job 14 fail/).click();
		await box.click();
		await page.keyboard.type("Compare one three four");
		await box.evaluate((el) =>
			(el as HTMLTextAreaElement).setSelectionRange(12, 12),
		);
		const caret = () =>
			box.evaluate((el) => (el as HTMLTextAreaElement).selectionStart);
		await page.keyboard.type("two ");
		await expect(box).toHaveValue("Compare one two three four");
		expect(await caret()).toBe(16);
		await page.keyboard.press("Backspace");
		await page.keyboard.press("Backspace");
		await expect(box).toHaveValue("Compare one twthree four");
		expect(await caret()).toBe(14);
		await page.keyboard.type("o ");
		// It is the draft of this session, and what is sent.
		await row(page, /^Fold rna-7/).click();
		await expect(box).toHaveValue("");
		await row(page, /^Why did job 14 fail/).click();
		await expect(box).toHaveValue("Compare one two three four");
		await box.press("Enter");
		await expect(box).toHaveValue("");
		await expect(turns(page).last()).toContainText(
			"You wrote: Compare one two three four",
		);
	});

test.describe("a session begins", () => {
	test("with its first message, and not before", async ({ page }) => {
		await open(page);
		await expect(rows(page)).toHaveCount(0);
		// Nothing is in a menu that would only make what is there already.
		await expect(head(page)).toHaveText("New session");
		await expect(head(page)).not.toHaveRole("button");
		await newSession(page);
		await expect(field(page)).toBeFocused();
		expect(await asked(page, "startSession")).toEqual([]);
		await say(page, "Is this stem conserved?");
		await expect(turns(page)).toContainText(
			"You wrote: Is this stem conserved?",
		);
		const starts = await asked(page, "startSession");
		expect(starts).toEqual([
			[
				1,
				{
					request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
					provider: "codex",
					preset: "project",
					model: "small",
				},
			],
		]);
		expect(await heard(page, "session-1")).toEqual(["Is this stem conserved?"]);
		await expect(rows(page)).toHaveCount(1);
		await expect(row(page, /^Is this stem conserved\?/)).toBeVisible();
		await expect(first(page)).toHaveCount(0);
		// The next message goes to the same one.
		await say(page, "And this one?");
		await expect(turns(page)).toHaveCount(2);
		expect(await asked(page, "startSession")).toHaveLength(1);
	});

	test("and says so while its runtime starts", async ({ page }) => {
		await open(page, { has: 1 });
		await newSession(page);
		await does(page, (sessions) => {
			sessions.starts = 1500;
		});
		await say(page, "Fold rna-7");
		await expect(said(page)).toHaveText(/Fold rna-7/);
		await expect(turns(page)).toContainText("Starting Codex…");
		await expect(first(page)).toHaveCount(0);
		await expect(head(page)).toContainText("Fold rna-7");
		// What is written meanwhile waits.
		await field(page).fill("And rna-8");
		await expect(send(page)).toHaveAccessibleDescription(
			"Codex is starting. You can send this in a moment.",
		);
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("And rna-8");
		await expect(turns(page)).toContainText("You wrote: Fold rna-7");
		await expect(turns(page)).toHaveCount(1);
		await expect(field(page)).toHaveText("And rna-8");
		await field(page).press("Enter");
		await expect(turns(page)).toHaveCount(2);
	});

	test("until it is stopped: the words are back, and what starts all the same is closed", async ({
		page,
	}) => {
		await open(page);
		await does(page, (sessions) => {
			sessions.starts = 1200;
		});
		await say(page, "Fold rna-7");
		await expect(turns(page)).toContainText("Starting Codex…");
		await stop(page).click();
		await expect(turns(page)).toHaveCount(0);
		await expect(field(page)).toHaveText("Fold rna-7");
		await expect(composer(page)).toContainText(
			"Not sent: you stopped it before Codex had started",
		);
		await expect(first(page)).toBeVisible();
		await expect
			.poll(() => asked(page, "withdrawStart"), { timeout: 5000 })
			.toEqual([[1, (await asked(page, "startSession"))[0][1].request_id]]);
		// Sent again, it is another session.
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Fold rna-7");
		// The one in which nothing was said is not in the list, and has taken no number.
		await expect(rows(page)).toHaveCount(1);
		await expect(head(page)).toHaveText("Fold rna-7");
		const [one, two] = await asked(page, "startSession");
		expect(one[1].request_id).not.toBe(two[1].request_id);
		expect(await heard(page, "session-1")).toEqual(["Fold rna-7"]);
	});

	test("and is stopped where the message has gone and nothing was told of it yet", async ({
		page,
	}) => {
		await open(page);
		await does(page, (sessions) => {
			sessions.begins = (service) => service.tells(false);
		});
		await say(page, "Work on it");
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						window.shellDev?.sessions.services.get("session-1")?.asked.length,
				),
			)
			.toBeGreaterThan(0);
		await expect.poll(() => heard(page, "session-1")).toHaveLength(1);
		await stop(page).click();
		await expect(turns(page)).toContainText("Stopping…");
		await does(page, (sessions) => sessions.of("session-1").tells(true));
		await expect(turns(page)).toContainText("Stopped by you");
		await expect(field(page)).toHaveText("");
	});

	test("or does not: the words are back with the reason, and nothing is in the list", async ({
		page,
	}) => {
		await open(page);
		await does(page, (sessions) =>
			sessions.breaks("startSession", {
				status: 502,
				code: "adapter_error" as never,
				detail: "Codex ended while it started.",
				record: null,
			}),
		);
		await say(page, "Fold rna-7");
		await expect(composer(page)).toContainText(
			"Not sent: Codex ended while it started. Send it again. If that does not help, start Codex in a terminal: it says more there.",
		);
		await expect(field(page)).toHaveText("Fold rna-7");
		await expect(turns(page)).toHaveCount(0);
		await expect(rows(page)).toHaveCount(0);
		await expect(
			page.getByRole("status").filter({ hasText: "Codex ended while" }),
		).toHaveCount(1);
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Fold rna-7");
	});

	test("once, however often the answer is lost", async ({ page }) => {
		await open(page);
		await does(page, (sessions) => {
			for (let i = 0; i < 3; i++)
				sessions.breaks("startSession", undefined, true);
		});
		await say(page, "Fold rna-7");
		await expect(composer(page)).toContainText(
			"Not sent: Studio could not find out whether Codex started. Send it again: that does not start Codex twice.",
			{ timeout: 10_000 },
		);
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Fold rna-7");
		const starts = await asked(page, "startSession");
		expect(starts).toHaveLength(4);
		expect(new Set(starts.map(([, body]) => body.request_id)).size).toBe(1);
		await expect(rows(page)).toHaveCount(1);
	});

	test("with what was chosen, and what is chosen while it starts counts for its first message too", async ({
		page,
	}) => {
		await open(page);
		const model = () =>
			composer(page).getByRole("button", { name: /^Model: / });
		await model().click();
		await page.getByRole("menuitemradio", { name: "Large" }).click();
		await does(page, (sessions) => {
			sessions.starts = 1500;
		});
		await say(page, "Fold rna-7");
		await expect(turns(page)).toContainText("Starting Codex…");
		await model().click();
		await page.getByRole("menuitemradio", { name: "Small" }).click();
		await expect(turns(page)).toContainText("You wrote: Fold rna-7");
		const [[, body]] = await asked(page, "startSession");
		expect(body.model).toBe("large");
		const told = await page.evaluate(() =>
			window.shellDev?.sessions.services
				.get("session-1")
				?.asked.filter(({ route }) =>
					["configureSession", "sendMessage"].includes(route),
				)
				.map((one) => [one.route, one.with[1]]),
		);
		expect(told).toEqual([
			["configureSession", { model: "small" }],
			["sendMessage", expect.objectContaining({ text: "Fold rna-7" })],
		]);
		await expect(model()).toHaveAccessibleName(/^Model: Small/);
		await expect(composer(page)).not.toContainText("From the next turn");
	});

	test("not with looser limits than those that were chosen while it started", async ({
		page,
	}) => {
		await open(page);
		await does(page, (sessions) => {
			sessions.starts = 1200;
			sessions.begins = (service) =>
				service.breaks("configureSession", {
					status: 502,
					code: "adapter_error" as never,
					detail: "The runtime did not answer.",
					record: null,
				});
		});
		await say(page, "Fold rna-7");
		await expect(turns(page)).toContainText("Starting Codex…");
		await composer(page)
			.getByRole("button", { name: /^Limits: / })
			.click();
		await page.getByRole("menuitemradio", { name: /^Ask first/ }).click();
		await expect(composer(page)).toContainText(
			"Not sent: Ask first could not be set. The runtime did not answer.",
		);
		await expect(field(page)).toHaveText("Fold rna-7");
		expect(await heard(page, "session-1")).toEqual([]);
	});

	test("and a choice leaves the person at the message, with the pointer and with the keyboard", async ({
		page,
	}) => {
		await open(page);
		const limits = () =>
			composer(page).getByRole("button", { name: /^Limits: / });
		await limits().click();
		await page.getByRole("menuitemradio", { name: /^Ask first/ }).click();
		await expect(field(page)).toBeFocused();
		await limits().focus();
		await page.keyboard.press("Enter");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("menu")).toHaveCount(0);
		await expect(field(page)).toBeFocused();
		// Whoever changes their mind has chosen nothing.
		await limits().click();
		await page.keyboard.press("Escape");
		await expect(limits()).toBeFocused();
	});

	test("with Ask first where the runtime cannot keep to the project", async ({
		page,
	}) => {
		await open(page, { offers: "asks-first" });
		await expect(
			composer(page).getByRole("button", { name: /^Limits: Ask first/ }),
		).toBeVisible();
		await say(page, "Fold rna-7");
		await expect(turns(page)).toContainText("You wrote: Fold rna-7");
		const [[, body]] = await asked(page, "startSession");
		expect(body.preset).toBe("ask");
	});
});

test.describe("the limits of the next session", () => {
	const button = (page: Page, label: string) =>
		composer(page).getByRole("button", {
			name: new RegExp(`^Limits: ${label}`),
		});
	const presets = async (page: Page) =>
		(await asked(page, "startSession")).map(([, { preset }]) => preset);

	test("are those of the one before where these are tighter, and never wider than usual", async ({
		page,
	}) => {
		await open(page);
		await choose(page, /^Read only/);
		await say(page, "What is in this file?");
		await expect(turns(page)).toHaveCount(1);
		await newSession(page);
		await expect(button(page, "Read only")).toBeVisible();
		await expect(first(page)).toContainText("It changes nothing");
		// What the person chooses for it counts.
		await choose(page, /^Ask first/);
		await say(page, "Fold rna-7");
		await expect(rows(page)).toHaveCount(2);
		// From the first one, which had the tightest.
		await row(page, /^What is in this file/).click();
		await expect(button(page, "Read only")).toBeVisible();
		await newSession(page);
		await expect(button(page, "Read only")).toBeVisible();
		await newSession(page);
		await expect(button(page, "Read only")).toBeVisible();
		await say(page, "And this one?");
		await expect(rows(page)).toHaveCount(3);
		expect(await presets(page)).toEqual(["read-only", "ask", "read-only"]);
	});

	test("are the usual ones otherwise, and what was chosen for one that has not begun stays", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Fold rna-7");
		await expect(turns(page)).toHaveCount(1);
		await newSession(page);
		await expect(button(page, "Work in this project")).toBeVisible();
		await choose(page, /^Ask first/);
		await field(page).fill("Later");
		await row(page, /^Fold rna-7/).click();
		await expect(button(page, "Work in this project")).toBeVisible();
		await newSession(page);
		await expect(field(page)).toHaveText("Later");
		await expect(button(page, "Ask first")).toBeVisible();
	});

	test("stay those of the one before that where the person goes elsewhere before it begins", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Fold rna-7");
		await expect(turns(page)).toHaveCount(1);
		await newSession(page);
		await choose(page, /^Read only/);
		await say(page, "What is in this file?");
		await expect(rows(page)).toHaveCount(2);
		await newSession(page);
		await field(page).fill("And this one?");
		await row(page, /^Fold rna-7/).click();
		await expect(button(page, "Work in this project")).toBeVisible();
		await newSession(page);
		await expect(field(page)).toHaveText("And this one?");
		await expect(button(page, "Read only")).toBeVisible();
		await field(page).press("Enter");
		await expect(rows(page)).toHaveCount(3);
		expect((await presets(page)).at(-1)).toBe("read-only");
	});

	test("are tightened for one that was being written, too, where the person comes to it from tighter ones", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Fold rna-7");
		await expect(turns(page)).toHaveCount(1);
		await newSession(page);
		await field(page).fill("Later");
		await expect(button(page, "Work in this project")).toBeVisible();
		await row(page, /^Fold rna-7/).click();
		await choose(page, /^Read only/);
		await newSession(page);
		await expect(field(page)).toHaveText("Later");
		await expect(button(page, "Read only")).toBeVisible();
	});

	test("are not wider for what was once chosen for one that is still empty", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Fold rna-7");
		await expect(turns(page)).toHaveCount(1);
		await newSession(page);
		await choose(page, /^Ask first/);
		await row(page, /^Fold rna-7/).click();
		// A tighter choice stays.
		await newSession(page);
		await expect(button(page, "Ask first")).toBeVisible();
		await choose(page, /^Work in this project/);
		// Nor is a choice undone for the one that is shown.
		await newSession(page);
		await expect(button(page, "Work in this project")).toBeVisible();
		await row(page, /^Fold rna-7/).click();
		await choose(page, /^Read only/);
		await newSession(page);
		await expect(button(page, "Read only")).toBeVisible();
		await say(page, "What is in this file?");
		await expect(rows(page)).toHaveCount(2);
		expect((await presets(page)).at(-1)).toBe("read-only");
	});

	test("are the chosen ones for one with words in it, wherever the person comes from", async ({
		page,
	}) => {
		await open(page);
		await choose(page, /^Read only/);
		await say(page, "What is in this file?");
		await expect(turns(page)).toHaveCount(1);
		await newSession(page);
		await choose(page, /^Work in this project/);
		await field(page).fill("Later");
		await row(page, /^What is in this file/).click();
		await newSession(page);
		await expect(field(page)).toHaveText("Later");
		await expect(button(page, "Work in this project")).toBeVisible();
	});

	test("take over what was chosen in the one before for its next turn", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Fold rna-7");
		await expect(turns(page)).toHaveCount(1);
		await choose(page, /^Read only/);
		await newSession(page);
		await expect(button(page, "Read only")).toBeVisible();
	});
});

test.describe("what is missing", () => {
	test("is said with the step that helps, and Send waits for it", async ({
		page,
	}) => {
		await open(page, { offers: "signed-out" });
		await expect(missing(page)).toContainText("Codex is not signed in");
		await expect(missing(page).locator("code")).toHaveText("codex login");
		await expect(first(page)).toHaveCount(0);
		await field(page).fill("Fold rna-7");
		await expect(send(page)).toHaveAccessibleDescription(
			"Codex is not signed in",
		);
		await field(page).press("Enter");
		await expect(field(page)).toHaveText("Fold rna-7");
		expect(await asked(page, "startSession")).toEqual([]);
		// The person has signed in, and asks Studio to look.
		await does(page, async (sessions) => {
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
		const said = await hears(page);
		await missing(page).getByRole("button", { name: "Look again" }).click();
		await expect(first(page)).toContainText("through your own API key");
		// The button has gone, and what it was pressed for can be done.
		await expect(field(page)).toBeFocused();
		expect(await said()).toEqual(["Codex is ready"]);
		// It was asked anew, and not for what the service remembers.
		expect((await asked(page, "listProviders")).at(-1)).toEqual([true]);
		await expect(field(page)).toHaveText("Fold rna-7");
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Fold rna-7");
	});

	test("is still said when Studio cannot look again, with the reason", async ({
		page,
	}) => {
		await open(page, { offers: "signed-out" });
		await does(page, (sessions) => {
			sessions.unreachable = {
				status: 503,
				code: null,
				detail: "Studio is stopping.",
				record: null,
			};
		});
		await missing(page).getByRole("button", { name: "Look again" }).click();
		await expect(missing(page)).toContainText(
			/Studio could not look again at \d\d:\d\d:\d\d: Studio is stopping\. If that does not change in a minute, quit Studio and open it again\./,
		);
		await expect(missing(page)).toContainText("Codex is not signed in");
		await expect(missing(page).locator("code")).toHaveText("codex login");
	});

	test("is looked for again when the window comes back to the front", async ({
		page,
	}) => {
		await open(page, { offers: "not-installed" });
		await expect(missing(page)).toContainText("Codex is not on this computer");
		const looks = async () => (await asked(page, "listProviders")).length;
		const before = await looks();
		await page.evaluate(() => window.dispatchEvent(new Event("focus")));
		await expect.poll(looks).toBe(before + 1);
		await expect(missing(page)).toContainText("Codex is not on this computer");
	});

	test("says what the command needs, where to give it, and that Studio has looked again", async ({
		page,
	}) => {
		await page.clock.install({ time: new Date("2026-12-27T10:00:00") });
		await open(page, { offers: "not-installed" });
		const notice = missing(page);
		await expect(notice).toContainText(
			"Installing it needs Node.js. Paste this into a terminal (on a Mac, the app Terminal)",
		);
		for (const name of ["Node.js", "Codex on GitHub"])
			await expect(notice.getByRole("button", { name })).toBeVisible();
		// Whoever listens hears the command with the rest.
		await expect(
			notice.getByRole("status").filter({ hasText: "npm install -g" }),
		).toHaveCount(1);
		// When it looked is of interest to whoever has asked it to.
		await expect(notice).not.toContainText("Studio looked at");
		await page.clock.runFor(60_000);
		await notice.getByRole("button", { name: "Look again" }).click();
		const looked = notice.getByRole("status").last();
		await expect(looked).toHaveText(
			/^Studio looked at 10:01:0\d, where Codex is usually installed and where your terminal finds it\.$/,
		);
	});

	test("is not known while Studio looks: what is written waits, and says for what", async ({
		page,
	}) => {
		await openShell(page, {
			width: 1280,
			height: 800,
			service: "sessions",
			offers: "slow",
		});
		await field(page).fill("Fold rna-7");
		await expect(send(page)).toHaveAccessibleDescription(
			"Studio is looking for Codex",
		);
		await field(page).press("Enter");
		await expect(first(page)).toBeVisible();
		await expect(field(page)).toHaveText("Fold rna-7");
		expect(await asked(page, "startSession")).toEqual([]);
		await expect(send(page)).not.toHaveAccessibleDescription(/looking for/);
		await field(page).press("Enter");
		await expect(turns(page)).toContainText("You wrote: Fold rna-7");
	});

	test("is not in the way of a session that is there", async ({ page }) => {
		await open(page, { offers: "signed-out", has: 1 });
		await expect(missing(page)).toBeVisible();
		await row(page, /Is this stem conserved/).click();
		await expect(turns(page)).toHaveCount(1);
		await expect(missing(page)).toHaveCount(0);
	});

	test("takes no room of the canvas from somebody who does not write to an agent", async ({
		page,
	}) => {
		await openShell(page, {
			width: 820,
			height: 700,
			service: "sessions",
			offers: "not-installed",
		});
		const strip = page.locator("[data-slot=composer-one-row]");
		// The agent panel has one of its own, out of sight.
		const notice = strip.locator("[data-slot=missing-notice]");
		await expect(strip).toBeVisible();
		await expect(notice).toHaveCount(0);
		await strip.getByRole("textbox").click();
		await expect(notice).toBeVisible();
		// It is not taken away under the pointer when the person goes back to the canvas.
		await page.getByRole("button", { name: "Stand-in tool" }).click();
		await expect(strip.getByRole("textbox")).not.toBeFocused();
		await expect(notice).toBeVisible();
		await strip.getByRole("textbox").fill("Fold rna-7");
		await expect(
			strip.getByRole("button", { name: "Send" }),
		).toHaveAccessibleDescription("Codex is not installed");
	});

	test("and on the canvas alone a message is not lost from sight: what became of it, and the way there", async ({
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
		await expect(box).toBeVisible();
		// Whose box it is, where there are several.
		await expect(box).toHaveAttribute(
			"placeholder",
			"Ask Agent 2 about your data…",
		);
		await box.fill("Work on it");
		await box.press("Enter");
		const line = strip.locator("[data-slot=live-line]");
		await expect(line).toContainText("Running: sleep 60");
		await expect(strip.locator("[data-slot=asked]")).toHaveText("“Work on it”");
		await does(page, (sessions) => sessions.of("session-2").finish());
		await expect(strip.locator("[data-slot=ended]")).toHaveText(
			/^Done · \d\d:\d\d$/,
		);
		await expect(strip.locator("[data-slot=asked]")).toHaveText("“Work on it”");
		await strip.getByRole("button", { name: "Show", exact: true }).click();
		await expect(
			page.locator("[data-slot=turn-summary] [data-card-heading]"),
		).toBeFocused();
	});

	test("and what is over at once is told there too", async ({ page }) => {
		await openShell(page, {
			width: 820,
			height: 700,
			service: "sessions",
			has: 1,
		});
		const strip = page.locator("[data-slot=composer-one-row]");
		// Nothing can go with a message yet, and so nothing is counted.
		await expect(strip.locator("[data-slot=attached-count]")).toHaveCount(0);
		await strip.getByRole("textbox").fill("Is it conserved?");
		await strip.getByRole("textbox").press("Enter");
		await expect(strip.locator("[data-slot=ended]")).toHaveText(/^Done · /);
	});

	test("may be an answer of the service", async ({ page }) => {
		await open(page, { offers: "unreachable" });
		await expect(missing(page)).toContainText(
			"Studio could not look for Codex",
		);
		await expect(missing(page)).toContainText("Studio is stopping.");
		await does(page, (sessions) => {
			sessions.unreachable = undefined;
		});
		await missing(page).getByRole("button", { name: "Look again" }).click();
		await expect(first(page)).toBeVisible();
	});
});

test.describe("several sessions", () => {
	test("in the strip under the canvas the box of one project is not kept for another", async ({
		page,
	}) => {
		await openShell(page, { width: 820, height: 700, service: "sessions" });
		const box = page
			.locator("[data-slot=composer-one-row]")
			.getByRole("textbox");
		await box.fill("For alpha");
		const was = await box.elementHandle();
		// The project is chosen in the sidebar, which is put away at this width.
		await page.getByRole("button", { name: "Sidebar", exact: true }).click();
		await inMenu(page, "Project beta");
		await expect(box).toHaveValue("");
		// Until a session of this project has been drawn there is no box: it would be the one of the other, and send there.
		expect(await was?.evaluate((element) => element.isConnected)).toBe(false);
	});

	test("each keep their draft, and New session leads back to the one that was being written", async ({
		page,
	}) => {
		await open(page, { has: 2 });
		await newSession(page);
		await field(page).fill("Something new");
		await row(page, /Is this stem/).click();
		await expect(turns(page)).toContainText("Is this stem conserved?");
		await expect(field(page)).toBeFocused();
		await expect(field(page)).toHaveText("");
		await field(page).fill("And why?");
		await row(page, /Fold rna-7/).click();
		await expect(turns(page)).toContainText("Fold rna-7");
		await expect(field(page)).toHaveText("");
		await row(page, /Is this stem/).click();
		await expect(field(page)).toHaveText("And why?");
		await newSession(page);
		await expect(field(page)).toHaveText("Something new");
		await expect(field(page)).toBeFocused();
		expect(await asked(page, "startSession")).toEqual([]);
	});

	test("two that begin with the same words are told apart by their numbers in the menu", async ({
		page,
	}) => {
		await open(page, { has: 1 });
		for (const _ of [1, 2]) {
			await newSession(page);
			await say(page, "Hello there");
			await expect(turns(page)).toContainText("Hello there");
		}
		await expect(head(page)).toHaveText("Hello there");
		await expect(head(page)).toHaveAccessibleDescription("Agent 3");
		await head(page).click();
		await expect(page.getByRole("menuitemradio")).toHaveText([
			/^Agent 3 · Hello there/,
			/^Agent 2 · Hello there/,
			/^Is this stem conserved\?/,
		]);
	});

	test("are listed with the most recent first, in the sidebar and under the name of the one that is shown", async ({
		page,
	}) => {
		await open(page, { has: 3 });
		await expect(rows(page)).toHaveText([
			/^Why did job 14 fail\?/,
			/^Fold rna-7/,
			/^Is this stem conserved\?/,
		]);
		await expect(row(page, /Fold rna-7/)).toHaveAccessibleDescription(
			/^Agent 2\. Last used on \d+ (January|February|March|April|May|June|July|August|September|October|November|December) \d{4} at \d\d:\d\d/,
		);
		await head(page).click();
		const items = page.getByRole("menuitemradio");
		await expect(items).toHaveCount(3);
		await items.nth(1).click();
		await expect(head(page)).toContainText("Fold rna-7");
		await expect(turns(page)).toContainText("Fold rna-7");
		await expect(row(page, /Fold rna-7/)).toHaveAttribute("aria-current", /.+/);
	});

	test("one that waits for the person while another is shown says so, and is one press away", async ({
		page,
	}) => {
		await open(page, { has: 1 });
		await newSession(page);
		await say(page, "Work on it");
		await expect(turns(page)).toContainText("sleep 60");
		await row(page, /Is this stem/).click();
		await expect(turns(page)).toContainText("Is this stem conserved?");
		await expect(row(page, /Work on it.*working/i)).toBeVisible();
		await does(page, (sessions) => {
			const service = sessions.of("session-2");
			service.finish();
			void service.routes.sendMessage("session-2", {
				message_id: "later",
				text: "Run touch one.txt",
			});
		});
		const line = page.locator("[data-slot=other-session-waits]");
		await expect(line).toHaveText(/^Work on it\s*Needs you\s*Show$/);
		// A long name is cut, and never what follows it.
		expect(
			await line.evaluate((el) =>
				[...el.children].map(
					(one) =>
						getComputedStyle(one).textOverflow === "ellipsis" ||
						getComputedStyle(one).flexShrink === "0",
				),
			),
		).toEqual([true, true, true]);
		await expect(row(page, /Work on it.*needs you/i)).toBeVisible();
		await expect(card(page)).toHaveCount(0);
		await line.getByRole("button", { name: "Show" }).click();
		await expect(card(page)).toContainText("touch one.txt");
		await expect(line).toHaveCount(0);
		await expect(
			card(page).locator('[data-agent-spot~="request"]'),
		).toBeFocused();
	});

	test("where several wait the line over another says how many, and leads to the one that has waited longest", async ({
		page,
	}) => {
		await open(page);
		for (const n of ["one", "two"]) {
			await newSession(page);
			await say(page, `Run touch ${n}.txt`);
			await expect(card(page)).toBeVisible();
		}
		await newSession(page);
		const line = page.locator("[data-slot=other-session-waits]");
		await expect(line).toHaveText(/^2 sessions\s*Need you\s*Show$/);
		await line.getByRole("button", { name: "Show" }).click();
		await expect(card(page)).toContainText("touch one.txt");
	});

	test("one that waits leads to the request also from the list", async ({
		page,
	}) => {
		await open(page, { has: 1 });
		await newSession(page);
		await say(page, "Run touch one.txt");
		await expect(card(page)).toBeVisible();
		await row(page, /Is this stem/).click();
		await expect(field(page)).toBeFocused();
		await row(page, /touch one\.txt.*needs you/i).click();
		await expect(
			card(page).locator('[data-agent-spot~="request"]'),
		).toBeFocused();
	});

	test("one that was written and not sent is in the list too, and leads back to its words", async ({
		page,
	}) => {
		await open(page, { has: 1 });
		await field(page).fill("Compare the two");
		await row(page, /Is this stem/).click();
		await expect(turns(page)).toHaveCount(1);
		await expect(field(page)).toHaveText("");
		await row(page, /not sent/).click();
		await expect(field(page)).toHaveText("Compare the two");
		await expect(field(page)).toBeFocused();
		await expect(turns(page)).toHaveCount(0);
	});

	test("one that comes to an end while another is shown says so until the person has been there", async ({
		page,
	}) => {
		await open(page, { has: 1 });
		await newSession(page);
		await say(page, "Work on it");
		await expect(turns(page)).toContainText("sleep 60");
		await row(page, /Is this stem/).click();
		await expect(turns(page)).toContainText("Is this stem conserved?");
		const said = await hears(page);
		await does(page, (sessions) => sessions.of("session-2").finish());
		// Whoever listens hears which one it is, for it is not the one they are in.
		await expect
			.poll(async () => (await said()).join("\n"))
			.toMatch(/^Agent 2: /m);
		const done = row(page, /^Work on it, new answer$/);
		await expect(done).toBeVisible();
		await head(page).click();
		await expect(
			page.getByRole("menuitemradio", { name: /Work on it.*New answer/ }),
		).toBeVisible();
		await page.keyboard.press("Escape");
		await done.click();
		await expect(row(page, /^Work on it, now$/)).toBeVisible();
		// What it did before this window followed it is no news.
		await expect(row(page, /new answer/)).toHaveCount(0);
	});

	test("are found where everything is searched, by what they are about and by number", async ({
		page,
	}) => {
		await open(page, { has: 3 });
		const search = page.getByRole("combobox", { name: /^Search/ });
		await page.keyboard.press("ControlOrMeta+k");
		await search.fill("stem");
		await page.keyboard.press("Enter");
		await expect(turns(page)).toContainText("Is this stem conserved?");
		await expect(field(page)).toBeFocused();
		await page.keyboard.press("ControlOrMeta+k");
		await search.fill("agent 2");
		await expect(page.getByRole("option")).toHaveText([/Fold rna-7/]);
		await page.keyboard.press("Enter");
		await expect(head(page)).toContainText("Fold rna-7");
		await page.keyboard.press("ControlOrMeta+k");
		await search.fill("new ses");
		await page.keyboard.press("Enter");
		await expect(head(page)).toContainText("New session");
		await expect(field(page)).toBeFocused();
	});

	test("a new one has a key of its own", async ({ page }) => {
		await open(page, { has: 1 });
		await row(page, /Is this stem/).click();
		await page.keyboard.press("ControlOrMeta+n");
		await expect(head(page)).toContainText("New session");
		await expect(field(page)).toBeFocused();
	});

	test("begun here is read from its record when the service has started again", async ({
		page,
	}) => {
		await open(page);
		await say(page, "Work on it");
		await expect(turns(page)).toContainText("sleep 60");
		await does(page, (sessions) => sessions.of("session-1").restart());
		await expect(turns(page)).toContainText("Interrupted", { timeout: 9000 });
		await expect(turns(page).locator("[data-slot=live-line]")).toHaveCount(0);
		await say(page, "Go on");
		await expect(turns(page)).toHaveCount(2);
	});

	test("the one that was shown is there again when the window opens again", async ({
		page,
	}) => {
		await open(page, { has: 2 });
		await row(page, /Is this stem/).click();
		await expect(turns(page)).toHaveCount(1);
		await page.reload();
		await expect(head(page)).toContainText("Is this stem conserved?");
		await expect(turns(page)).toContainText("Is this stem conserved?");
		await expect(first(page)).toHaveCount(0);
	});

	test("one that was shown and is not there any more leaves the place to a new one", async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem("isd.agent.v2:1", "session-gone"),
		);
		await open(page, { has: 1 });
		await expect(head(page)).toContainText("New session");
		await expect(first(page)).toBeVisible();
		await expect(rows(page)).toHaveCount(1);
	});

	test("what is typed in the middle of a message stays where it is typed", async ({
		page,
	}) => {
		await open(page);
		await field(page).fill("Fold rna-7");
		await field(page).press("Home");
		for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
		await page.keyboard.type(" and compare", { delay: 5 });
		await expect(field(page)).toHaveText("Fold and compare rna-7");
	});
});

for (const draft of ["", "Half a thought"])
	test(`the menu at the panel's name leads to the message box of the session that is chosen${draft && ", also from a draft"}`, async ({
		page,
	}) => {
		await open(page, { has: 2 });
		await field(page).fill(draft);
		await head(page).focus();
		await page.keyboard.press("Enter");
		await page.getByRole("menuitemradio", { name: /Is this stem/ }).focus();
		await page.keyboard.press("Enter");
		await expect(turns(page)).toContainText("Is this stem conserved?");
		await expect(field(page)).toBeFocused();
		await page.waitForTimeout(400);
		await expect(field(page)).toBeFocused();
	});
