// A request in the agent panel at /?shell (docs/design/workspace-interaction.md, section 4): an answer is never given by accident,
// and never without what it is about having been in view. The timings are those with which a reader got an answer that nobody
// meant to give; the presses are real ones, down and up on their own.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
	agentWords,
	firstLine,
	mayHideAPart,
	signsBy,
	signsOfRequest,
	signsSay,
} from "../src/design-system/components/AgentText";
import { AnswerRecord } from "../src/design-system/components/AnswerRecord";
import { ActivityRow, LiveLine } from "../src/design-system/components/Turns";
import { hold } from "./clock";
import {
	DEV,
	drawn,
	goAndPress,
	layoutKey,
	MOD,
	messageField,
	type OpenOptions,
	openShell,
	region,
	resizeTo,
	settle,
	THEMES,
	toggle,
} from "./shell-page";

test.use({ baseURL: DEV });
// Most of them wait for a second, more than once.
test.describe.configure({ mode: "parallel" });

const WIDE = { width: 1360, height: 860 };
const ANSWERS = [
	"Allow once",
	"Allow for this session",
	"Deny…",
	"Deny and stop",
] as const;
const AGENT_SAYS = "The agent says";
const slot = (page: Page, name: string): Locator =>
	region(page, "agent").locator(`[data-slot="${name}"]`);
const card = (page: Page) => slot(page, "request-card");
const heading = (page: Page) => card(page).getByRole("heading");
const answer = (page: Page, name: (typeof ANSWERS)[number]) =>
	card(page).getByRole("button", { name, exact: true });
const records = (page: Page) => slot(page, "answer-record");
const command = (page: Page) =>
	card(page).getByRole("group", { name: "Command" });
const reason = (page: Page) =>
	card(page).getByRole("group", { name: AGENT_SAYS });
const under = (page: Page) => slot(page, "answers-say");
const TOO_EARLY = "Too early: nothing was answered. Press again.";
const ANOTHER = "This is another request. Press again to answer it.";
/** A record names the command on its line, and opens to all that the card had said. */
const opened = async (record: Locator) => {
	await record.getByRole("button").click();
	return record.locator("dl");
};
/** Whole lines of a text, by what a press on their two ends would hit: which stand clear of every edge and cover, and how many it has. */
const linesOf = (at: Locator) =>
	at.evaluate((el) => {
		const text = el.querySelector("[data-text]") as HTMLElement;
		const box = text.getBoundingClientRect();
		const line = Number.parseFloat(getComputedStyle(text).lineHeight);
		const count = Math.round(box.height / line);
		const clear = Array.from({ length: count }, (_, i) => i).filter((i) =>
			[2, line - 2].every((y) =>
				[4, box.width - 4].every((x) =>
					text.contains(
						document.elementFromPoint(box.left + x, box.top + i * line + y),
					),
				),
			),
		);
		return { clear, count };
	});
/** The answers can be given. */
const live = (page: Page) =>
	expect(card(page)).not.toHaveAttribute("data-settling", { timeout: 5000 });
const waits = (page: Page) =>
	expect(card(page)).toHaveAttribute("data-settling");
const isWaiting = async (page: Page) =>
	(await card(page).getAttribute("data-settling")) !== null;
/** How long the answers go on waiting, in the page's own milliseconds, to the next 50. */
const waited = async (page: Page) => {
	let ms = 0;
	for (; ms < 3000 && (await isWaiting(page)); ms += 50)
		await page.clock.runFor(50);
	return ms;
};
/** Below 868 px it opens on the canvas, whatever was shown before, and "Show" leads to the request. */
const openLow = async (page: Page, options: OpenOptions) => {
	await openShell(page, {
		...options,
		stored: { [layoutKey("alpha")]: { version: 1 } },
	});
	return page.getByRole("button", { name: "Show", exact: true });
};
const middle = async (at: Locator) => {
	const b = await at.boundingBox();
	if (!b) throw new Error("it is not drawn");
	return [b.x + b.width / 2, b.y + b.height / 2] as const;
};
const boxOf = async (at: Locator) => {
	const b = await at.boundingBox();
	if (!b) throw new Error("it is not drawn");
	return b;
};
/** From now: resolves when so many ms have gone by, however long what is between took. */
const clock = () => {
	const start = Date.now();
	return (page: Page, ms: number) =>
		page.waitForTimeout(Math.max(0, start + ms - Date.now()));
};

/** The page itself has had this long: its timers have run, however slow the machine is. The card looks every 100 ms. */
const pageHas = (page: Page, ms: number) =>
	page.evaluate(async (ms) => {
		for (let at = 0; at < ms; at += 100)
			await new Promise((r) => setTimeout(r, 100));
	}, ms);

test.describe("after an answer the pointer still rests where it pressed, and the next press there is for the request that has gone", () => {
	const wide = { ...WIDE, requests: 2 as const };
	const isAnother = async (page: Page, given = 1) => {
		await expect(under(page)).toHaveText(ANOTHER);
		await expect(card(page).getByRole("status")).toHaveText(ANOTHER);
		await expect(records(page)).toHaveCount(given);
	};
	/** One is answered with the pointer, and the next has come. */
	const answerOne = async (page: Page, name: (typeof ANSWERS)[number]) => {
		await live(page);
		const at = await middle(answer(page, name));
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(1);
		await expect(heading(page)).toContainText("Next request");
		return at;
	};

	for (const name of ["Allow once", "Allow for this session"] as const)
		test(`a second press on “${name}” is not taken, however long after`, async ({
			page,
		}) => {
			test.setTimeout(60_000);
			for (const later of [1200, 2500, 5000]) {
				await openShell(page, WIDE);
				const at = await answerOne(page, name);
				await page.waitForTimeout(later);
				await live(page);
				await page.mouse.click(...at);
				await isAnother(page);
				// The whole second begins again, and then the answer is for this one.
				await waits(page);
				await page.waitForTimeout(700);
				await waits(page);
				await live(page);
				await page.mouse.click(...at);
				await expect(records(page)).toHaveCount(2);
			}
		});

	test("it counts at once when the pointer has gone 8 px since the request came, and not with less", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		let [x, y] = await answerOne(page, "Allow once");
		await page.mouse.move(x + 5, y + 5);
		await page.mouse.move(x, y);
		await page.mouse.move(x - 5, y - 4);
		await live(page);
		await page.mouse.down();
		await page.mouse.up();
		await isAnother(page);

		await openShell(page, WIDE);
		[x, y] = await answerOne(page, "Allow once");
		// It need not have left the answer: whoever moves the hand is about to do something else.
		await page.mouse.move(x + 6, y + 6);
		await page.mouse.move(x, y);
		await live(page);
		await page.mouse.down();
		await page.mouse.up();
		await expect(records(page)).toHaveCount(2);
	});

	test("a second click at once says it too, and the next press is for this request", async ({
		page,
	}) => {
		await openShell(page, wide);
		const at = await answerOne(page, "Allow once");
		await page.mouse.click(...at);
		await isAnother(page);
		await page.waitForTimeout(400);
		// It came in the second that has begun again.
		await page.mouse.click(...at);
		await expect(under(page)).toHaveText(TOO_EARLY);
		await expect(records(page)).toHaveCount(1);
		await live(page);
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(2);
	});

	test("a request that comes long after the answer is another one too", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		/** The turn is stopped, the next one asks after some seconds, and the pointer has rested at one place in between. */
		const goOn = async (rests: readonly [number, number]) => {
			await openShell(page, WIDE);
			await live(page);
			await answer(page, "Deny and stop").click();
			await expect(card(page)).toHaveCount(0);
			await page.mouse.move(...rests);
			await messageField(page).fill("Go on");
			await page.keyboard.press("Enter");
			await expect(card(page)).toBeVisible({ timeout: 10_000 });
			await live(page);
			return middle(answer(page, "Allow once"));
		};
		const at = await goOn([8, 8]);
		expect(await goOn(at)).toEqual(at);
		await page.mouse.down();
		await page.mouse.up();
		await isAnother(page);
	});

	test("so is one that takes the place of a request that the runtime took back", async ({
		page,
	}) => {
		await openShell(page, wide);
		await live(page);
		await page.mouse.move(...(await middle(answer(page, "Allow once"))));
		await page.evaluate(() => window.shellDev?.withdraw());
		await expect(records(page)).toContainText("Withdrawn");
		await page.mouse.move(...(await middle(answer(page, "Allow once"))));
		await live(page);
		await page.mouse.down();
		await page.mouse.up();
		await isAnother(page);
	});

	test("so is something else that is asked under the same id, and it waits for a second like every other", async ({
		page,
	}) => {
		for (const [where, about] of [
			[undefined, "python analysis/embed.py"],
			["/data/shared", "/data/shared"],
		] as const) {
			await openShell(page, WIDE);
			await live(page);
			const at = await middle(answer(page, "Allow once"));
			await page.mouse.move(...at);
			await page.evaluate((where) => window.shellDev?.askInstead(where), where);
			await expect(card(page)).toContainText(about);
			await waits(page);
			await live(page);
			await page.mouse.move(...(await middle(answer(page, "Allow once"))));
			await page.mouse.down();
			await page.mouse.up();
			await isAnother(page, 0);
		}
	});

	test("a request of which the card says something else about hidden parts is another one", async ({
		page,
	}) => {
		await openShell(page, { ...wide, requests: "own-sign" });
		await live(page);
		await page.evaluate(() => window.shellDev?.askInstead({ own: 0 }));
		await expect(slot(page, "hidden-parts")).toContainText("Studio hides what");
		await waits(page);
	});

	test("whoever is in the card when something else is asked there is at its heading then, and what they wrote is kept", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").click();
		await page.keyboard.type("no network today");
		await page.evaluate(() => window.shellDev?.askInstead());
		await expect(command(page)).toContainText("embed.py");
		await expect(heading(page)).toBeFocused();
		await live(page);
		await answer(page, "Deny…").focus();
		await page.keyboard.press("Enter");
		await expect(card(page).getByLabel("Why", { exact: true })).toHaveValue(
			"no network today",
		);
		// Whoever writes elsewhere goes on there.
		await openShell(page, WIDE);
		await messageField(page).fill("And");
		await page.evaluate(() => window.shellDev?.askInstead());
		await expect(command(page)).toContainText("embed.py");
		await expect(messageField(page)).toBeFocused();
	});

	test("the first request of all, and one that the person has brought, are not", async ({
		page,
	}) => {
		await openShell(page, wide);
		await live(page);
		await page.mouse.move(...(await middle(answer(page, "Allow once"))));
		await card(page).getByRole("button", { name: "Next request" }).focus();
		await page.keyboard.press("Enter");
		await expect(card(page)).toContainText("Request 2 of 2");
		await live(page);
		await page.mouse.down();
		await page.mouse.up();
		await expect(records(page)).toHaveCount(1);
	});

	test("a key is as it is: nobody stands on an answer when a request comes", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answerOne(page, "Allow once");
		await answer(page, "Allow once").focus();
		await live(page);
		await page.keyboard.press("Enter");
		await expect(records(page)).toHaveCount(2);
	});
});

test.describe("with a finger, which is nowhere between two presses", () => {
	test.use({ hasTouch: true });
	test("the first press after an answer is always the one that is told", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		const tap = async (name: (typeof ANSWERS)[number]) => {
			await page.touchscreen.tap(...(await middle(answer(page, name))));
		};
		// Nothing was answered before the first.
		await tap("Allow once");
		await expect(records(page)).toHaveCount(1);
		await expect(heading(page)).toContainText("Next request");
		await live(page);
		// Also on another answer than the one before.
		await tap("Allow for this session");
		await expect(under(page)).toHaveText(ANOTHER);
		await expect(records(page)).toHaveCount(1);
		await live(page);
		await tap("Allow for this session");
		await expect(records(page)).toHaveCount(2);
	});

	test("also one that takes its time: the browser sends the click of a finger after the press has ended", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		const input = await page.context().newCDPSession(page);
		const tap = async (ms: number) => {
			const [x, y] = await middle(answer(page, "Allow once"));
			await input.send("Input.dispatchTouchEvent", {
				type: "touchStart",
				touchPoints: [{ x, y }],
			});
			await page.waitForTimeout(ms);
			await input.send("Input.dispatchTouchEvent", {
				type: "touchEnd",
				touchPoints: [],
			});
		};
		for (const ms of [30, 150, 250, 400]) {
			await openShell(page, WIDE);
			await live(page);
			await tap(ms);
			await expect(records(page), `${ms} ms`).toHaveCount(1);
			await expect(heading(page)).toContainText("Next request");
			await live(page);
			await tap(ms);
			await expect(under(page), `${ms} ms`).toHaveText(ANOTHER);
			await expect(records(page)).toHaveCount(1);
		}
	});
});

test.describe("an answer counts from a second after the answers came into view, and by when its press began", () => {
	for (const { width, height } of [
		{ width: 640, height: 480 },
		{ width: 720, height: 450 },
	])
		test(`the press on Show, made twice, answers nothing at ${width} × ${height}`, async ({
			page,
		}) => {
			test.setTimeout(60_000);
			await page.clock.install();
			for (const apart of [90, 250, 410]) {
				const show = await openLow(page, { width, height, requests: "long" });
				const [x, y] = await middle(show);
				// By the page's own clock: half a second after a press that came too early the next one counts, and on a slow
				// machine the presses would come that far apart.
				await hold(page);
				await page.mouse.click(x, y);
				await page.clock.runFor(apart);
				await page.mouse.click(x, y);
				await expect(card(page)).toBeVisible();
				// And wherever else on the answers the second one falls.
				for (const name of ANSWERS) {
					await page.mouse.click(...(await middle(answer(page, name))));
					await page.clock.runFor(apart);
				}
				await expect(records(page), `${apart} ms apart`).toHaveCount(0);
				await expect(under(page)).toHaveText(TOO_EARLY);
				await expect(
					card(page).getByRole("group", { name: "Deny" }),
				).toHaveCount(0);
				await page.clock.resume();
			}
		});

	for (const [requests, width, height] of [
		["address", 1360, 480],
		["long", 1360, 440],
		["long", 320, 256],
		["tool", 320, 256],
		["rerun", 640, 480],
	] as const)
		test(`${requests}: before anybody comes to an answer it is told what the one for the session covers, at ${width} × ${height}`, async ({
			page,
		}) => {
			await openLow(page, { width, height, requests });
			const show = page.getByRole("button", { name: "Show", exact: true });
			if (await show.count()) await show.click();
			await page.mouse.move(5, 5);
			await drawn(page);
			const holds = answer(page, "Allow for this session").locator(
				"[data-slot=answer-holds]",
			);
			if (await holds.isVisible()) return;
			await expect(under(page)).toHaveText(/“For this session”: \S+/, {
				useInnerText: true,
			});
			await expect(under(page)).toHaveText(
				requests === "address"
					? /from any command/
					: requests === "tool"
						? /this tool/
						: /without limits/,
				{ useInnerText: true },
			);
		});

	for (const [requests, says] of [
		[
			"long",
			/^Runs this without limits: it can change any file and use the network\.$/,
		],
		["other", /^Allows it\. Studio cannot say what that does\.$/],
	] as const)
		test(`${requests}: where what matters most of it is out of sight, what allowing it does stands over the answers`, async ({
			page,
		}) => {
			const show = await openLow(page, { width: 720, height: 450, requests });
			await show.click();
			await page.mouse.move(5, 5);
			const body = card(page).locator("[data-lead]").first();
			await expect(body).not.toBeInViewport();
			await expect(under(page)).toHaveText(says, { useInnerText: true });
			await expect(under(page)).toBeInViewport({ ratio: 1 });
			// Once it has been scrolled to it is not said twice.
			await body.evaluate((el) => el.scrollIntoView({ block: "center" }));
			await expect(under(page)).not.toHaveText(says, { useInnerText: true });
		});

	test("the first request of a turn waits like every other", async ({
		page,
	}) => {
		test.setTimeout(90_000);
		await openShell(page, WIDE);
		const places = [];
		for (const name of ANSWERS) places.push(await middle(answer(page, name)));
		for (const [i, after] of [0, 155, 320, 420, 660, 880].entries()) {
			await openShell(page, { ...WIDE, agent: "idle" });
			await messageField(page).fill("How many?");
			await page.mouse.move(...places[i % 4]);
			const came = page.evaluate(
				(after) =>
					new Promise<void>((resolve) => {
						const look = () =>
							document.querySelector("[data-slot=request-card]")
								? setTimeout(resolve, after)
								: requestAnimationFrame(look);
						look();
					}),
				after,
			);
			await page.keyboard.press("Enter");
			await came;
			await page.mouse.down();
			await page.mouse.up();
			await page.waitForTimeout(150);
			await expect(card(page), `${after} ms after it came`).toBeVisible();
			await expect(records(page)).toHaveCount(0);
			await expect(answer(page, "Deny…")).toBeVisible();
		}
	});

	test("a press that began while they waited counts for nothing, also when it is let go after that", async ({
		page,
	}) => {
		test.setTimeout(90_000);
		for (const [down, up] of [
			[600, 1200],
			[900, 1100],
			[300, 1200],
			[700, 1150],
			[850, 2300],
		]) {
			await openShell(page, WIDE);
			await live(page);
			const at = await middle(answer(page, "Allow once"));
			await page.mouse.click(...at);
			const until = clock();
			await expect(heading(page)).toContainText("Next request");
			await until(page, down);
			await page.mouse.down();
			await until(page, up);
			await page.mouse.up();
			await page.waitForTimeout(100);
			await expect(records(page), `${down} to ${up}`).toHaveCount(1);
			await expect(answer(page, "Allow once")).toBeVisible();
		}
		// The next one is meant.
		await live(page);
		await page.mouse.down();
		await page.mouse.up();
		await expect(records(page)).toHaveCount(2);
	});

	test("clicks that go on and on answer nothing: each begins the second anew", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await page.mouse.click(...(await middle(answer(page, "Allow once"))));
		await expect(records(page)).toHaveCount(1);
		await expect(heading(page)).toContainText("Next request");
		const at = await middle(answer(page, "Allow once"));
		for (let i = 0; i < 12; i++) {
			await page.mouse.click(...at);
			await page.waitForTimeout(i % 2 ? 200 : 300);
			await waits(page);
		}
		await expect(records(page)).toHaveCount(1);
		await live(page);
	});

	test("a key that is held answers nothing, neither while it repeats nor when it is let go", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		for (const key of ["Space", "Enter"]) {
			await openShell(page, WIDE);
			await live(page);
			await page.mouse.click(...(await middle(answer(page, "Allow once"))));
			await expect(heading(page)).toContainText("Next request");
			await answer(page, "Allow once").focus();
			await page.keyboard.down(key);
			for (let i = 0; i < 14; i++) {
				await page.waitForTimeout(100);
				// Without a release between them this is the system's repeat.
				await page.keyboard.down(key);
			}
			await page.keyboard.up(key);
			await page.waitForTimeout(100);
			await expect(records(page), key).toHaveCount(1);
			await live(page);
			// A keyboard may be set to repeat only after more than the second that the answers wait.
			await heading(page).focus();
			await page.keyboard.down(key);
			await answer(page, "Allow once").focus();
			await live(page);
			await page.keyboard.down(key);
			await page.keyboard.up(key);
			await page.waitForTimeout(100);
			await expect(records(page), `${key}, repeated late`).toHaveCount(1);
			await live(page);
			await page.keyboard.press(key);
			await expect(records(page), `${key}, pressed anew`).toHaveCount(2);
		}
	});

	test("assistive technology clicks without a press: that counts once they can be given, and not before", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		const click = () =>
			answer(page, "Allow once").evaluate((el: HTMLElement) => el.click());
		await waits(page);
		await click();
		await expect(records(page)).toHaveCount(0);
		await live(page);
		await click();
		await expect(records(page)).toHaveCount(1);
	});

	test("they wait again after previous and next, after the panel was away, and when the window comes back to the front", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await page.clock.install();
		await openShell(page, { ...WIDE, requests: 2 });
		await live(page);
		// The page's second goes by only when it is told to: a slow machine would be over it before anyone has looked.
		await hold(page);
		const second = async () => {
			await page.clock.runFor(1200);
			await live(page);
		};
		const at = await middle(answer(page, "Allow once"));
		await card(page).getByRole("button", { name: "Next request" }).click();
		await waits(page);
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(0);

		await second();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(card(page)).toBeHidden();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(0);
		await waits(page);

		await second();
		await page.evaluate(() => {
			Object.assign(document, { hasFocus: () => false });
			window.dispatchEvent(new Event("blur"));
		});
		// Behind other windows it looks as before. The press that brings it to the front comes with its focus.
		await page.clock.runFor(300);
		await live(page);
		await page.evaluate(() => {
			Object.assign(document, { hasFocus: () => true });
			window.dispatchEvent(new Event("focus"));
		});
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(0);
		await waits(page);
		await second();
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(1);
	});

	test("below 868 px they wait again when the switch has shown the canvas between", async ({
		page,
	}) => {
		await (await openLow(page, { width: 720, height: 900 })).click();
		await live(page);
		const at = await middle(answer(page, "Allow once"));
		await page.getByRole("button", { name: "Canvas", exact: true }).click();
		await expect(card(page)).toBeHidden();
		await page.getByRole("button", { name: /^Agent, / }).click();
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(0);
		await waits(page);
	});

	test("they wait again after a move of a few px", async ({ page }) => {
		await openShell(page, WIDE);
		await live(page);
		const before = await boxOf(answer(page, "Allow once"));
		await page.setViewportSize({ width: WIDE.width, height: WIDE.height - 8 });
		await waits(page);
		const by = Math.abs((await boxOf(answer(page, "Allow once"))).y - before.y);
		expect(by).toBeGreaterThan(4);
		expect(by).toBeLessThan(12);
	});

	test("they wait again when they have moved, and when something lay over them", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await resizeTo(page, WIDE.width, WIDE.height - 3);
		await page.waitForTimeout(200);
		await live(page);
		await resizeTo(page, WIDE.width, WIDE.height - 40);
		await page.mouse.click(...(await middle(answer(page, "Allow once"))));
		await expect(records(page)).toHaveCount(0);
		await waits(page);
		await live(page);
		// The project's menu makes the page behind it out of reach, and the answers with it.
		await page.getByRole("button", { name: /^Project Stand-in/ }).click();
		await waits(page);
		await page.waitForTimeout(1200);
		await waits(page);
		await page.keyboard.press("Escape");
		await live(page);
	});

	test("nothing that the person did not do moves the answers once they can be given", async ({
		page,
	}) => {
		test.setTimeout(90_000);
		for (const [size, requests] of [
			[{ width: 1360, height: 860 }, undefined],
			[{ width: 960, height: 640 }, undefined],
			[{ width: 900, height: 640 }, "long"],
			[{ width: 960, height: 720 }, "long"],
		] as const) {
			await openShell(page, { ...size, requests });
			await live(page);
			const at = await boxOf(answer(page, "Allow once"));
			const composer = await boxOf(slot(page, "composer"));
			// Another request comes: the card has one more row to show.
			await page.evaluate(() => window.shellDev?.ask());
			await expect(card(page)).toContainText("Request 1 of 2");
			await drawn(page);
			expect(await boxOf(answer(page, "Allow once"))).toEqual(at);
			expect(await boxOf(slot(page, "composer"))).toEqual(composer);
			await page.waitForTimeout(250);
			await live(page);
		}
	});

	test("a press on an answer moves nothing under it: the message keeps its focus and its chips", async ({
		page,
	}) => {
		await openShell(page, { width: 900, height: 640, requests: "long" });
		await messageField(page).click();
		await expect(slot(page, "composer-tray")).toBeVisible();
		await live(page);
		const at = await boxOf(answer(page, "Deny…"));
		await page.mouse.move(...(await middle(answer(page, "Deny…"))));
		await page.mouse.down();
		await drawn(page);
		expect(await boxOf(answer(page, "Deny…"))).toEqual(at);
		await expect(messageField(page)).toBeFocused();
		await page.mouse.up();
		await expect(card(page).getByLabel("Why", { exact: true })).toBeFocused();
	});
});

test.describe("all four answers are in view, whole", () => {
	/** Every answer whose four corners and middle a press would hit. */
	const inReach = (page: Page) =>
		page.evaluate(() =>
			[...document.querySelectorAll<HTMLElement>("[data-answer]")]
				.filter((el) => {
					const b = el.getBoundingClientRect();
					return (
						b.height >= 34 &&
						[
							[b.left + 6, b.top + 3],
							[b.right - 6, b.top + 3],
							[b.left + 6, b.bottom - 3],
							[b.right - 6, b.bottom - 3],
							[(b.left + b.right) / 2, (b.top + b.bottom) / 2],
						].every(([x, y]) => el.contains(document.elementFromPoint(x, y)))
					);
				})
				// Its name, without what it lets happen.
				.map((el) => el.firstChild?.textContent),
		);

	for (const [width, height] of [
		[640, 480],
		[720, 450],
		[900, 640],
		[960, 640],
		[1440, 900],
		// What an interface zoom of 200 % makes of the smallest window.
		[320, 256],
	])
		test(`at ${width} × ${height}, whatever waits`, async ({ page }) => {
			for (const requests of [undefined, 2, "long", "hiding", "key"] as const) {
				const show = await openLow(page, { width, height, requests });
				if (width < 868) await show.click();
				await expect(card(page)).toBeVisible();
				// A command of which a part is hidden cannot be allowed for longer.
				const all = ANSWERS.filter(
					(name) => requests !== "key" || name !== "Allow for this session",
				);
				expect(await inReach(page), String(requests)).toEqual(all);
				await expect(slot(page, "composer")).toBeInViewport({ ratio: 1 });
				// Written in, a low composer shows its chips.
				await messageField(page).focus();
				await drawn(page);
				expect(await inReach(page), `${requests}, written in`).toEqual(all);
			}
		});

	test("at every height, with the message focused and with much written in it", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await openShell(page, { width: 900, height: 900, requests: "long" });
		for (let height = 900; height >= 460; height -= 40) {
			await resizeTo(page, 900, height);
			await messageField(page).fill("");
			await messageField(page).blur();
			await drawn(page);
			expect(await inReach(page), `${height}`).toEqual([...ANSWERS]);
			await messageField(page).fill(Array(9).fill("a line").join("\n"));
			await drawn(page);
			expect(await inReach(page), `${height}, written`).toEqual([...ANSWERS]);
			await expect(slot(page, "composer")).toBeInViewport({ ratio: 1 });
		}
	});
});

test.describe("the command is shown", () => {
	const more = (page: Page) =>
		card(page).getByRole("button", {
			name: /^\d+ more lines? of the command$/,
		});
	const above = (page: Page) =>
		card(page).getByRole("button", {
			name: /^\d+ lines? above in the command$/,
		});
	const whole = (at: Locator) =>
		at.evaluate((el) => el.scrollHeight - el.clientHeight <= 1);

	test("the card opens as high as the command needs, and nothing says that something is missing", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 900, requests: "long" });
		expect(await whole(command(page))).toBe(true);
		await expect(more(page)).toHaveCount(0);
		await expect(command(page)).not.toHaveAttribute("tabindex");
		await expect(command(page).getByText("EOF").last()).toBeInViewport();
		// One line is one line high.
		await openShell(page, { width: 1360, height: 900 });
		expect((await boxOf(command(page))).height).toBe(18 + 18);
	});

	test("there is a button at every height that cuts a line, be it only one", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		const cut = new Set<number>();
		await openShell(page, { width: 960, height: 900, requests: "long" });
		for (let height = 900; height >= 560; height -= 9) {
			await page.setViewportSize({ width: 960, height });
			await drawn(page);
			const { clear, count } = await linesOf(command(page));
			const below = count - clear.length;
			if (below === 0) await expect(more(page), `${height}`).toHaveCount(0);
			else
				await expect(more(page), `${height}`).toHaveAccessibleName(
					`${below} more ${below === 1 ? "line" : "lines"} of the command`,
				);
			cut.add(below);
		}
		// One is never missing by itself: the row that says so takes the place of another.
		expect(cut.has(0) && cut.has(2) && !cut.has(1)).toBe(true);
	});

	test("where the panel is too low for a line of it nothing is allowed, and it says so", async ({
		page,
	}) => {
		await (
			await openLow(page, { width: 480, height: 320, requests: "long" })
		).click();
		for (let press = 0; press < 3; press++) {
			await live(page);
			await answer(page, "Allow once").click();
			await expect(under(page)).toHaveText(
				"Not allowed yet: there is no room to show the command here. Make the window larger.",
			);
		}
		await expect(records(page)).toHaveCount(0);
	});

	/** Something lies over a part of the window from the first moment, as a toast can. */
	const layOver = (
		page: Page,
		box: { x: number; y: number; width: number; height: number },
	) =>
		page.addInitScript(({ x, y, width, height }) => {
			addEventListener("DOMContentLoaded", () => {
				const over = document.createElement("div");
				over.id = "over";
				over.style.cssText = `position:fixed;z-index:99;left:${x}px;top:${y}px;width:${width}px;height:${height}px`;
				document.body.append(over);
			});
		}, box);

	test("a line that something lies over has not been shown, and the card does not say that it is", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, height: 1000, requests: "long" });
		const { x, y } = await boxOf(command(page));
		// A narrow thing over a few letters of the third line and the fourth.
		await layOver(page, {
			x: x + 100,
			y: y + 9 + 2 * 18,
			width: 40,
			height: 36,
		});
		await openShell(page, { ...WIDE, height: 1000, requests: "long" });
		await expect(more(page)).toHaveCount(0);
		for (const _ of [1, 2]) {
			await live(page);
			await answer(page, "Allow once").click();
			await expect(under(page)).toHaveText(
				"Not allowed yet: 2 more lines of the command.",
			);
			await expect(records(page)).toHaveCount(0);
		}
		await page.evaluate(() => document.getElementById("over")?.remove());
		// They have been shown now, and nothing more is said of them.
		await answer(page, "Allow once").hover();
		await expect(under(page)).toHaveText(
			"Runs this once without limits: it can change any file and use the network.",
		);
		await page.waitForTimeout(300);
		await live(page);
		await answer(page, "Allow once").click();
		await expect(records(page)).toHaveText([/^You allowed this once/]);
	});

	test("a line that the card's upper edge cuts has not been shown, though its middle is in sight", async ({
		page,
	}) => {
		await (
			await openLow(page, { width: 720, height: 450, requests: "long" })
		).click();
		await live(page);
		// The person holds the card with 6 px of the first line under its edge, and at another width the lines are other lines.
		await card(page)
			.locator("[data-card-body]")
			.evaluate((el) => {
				const text = el.querySelector("[data-text]") as HTMLElement;
				const by =
					text.getBoundingClientRect().top - el.getBoundingClientRect().top + 6;
				const held = window as unknown as { let?: true };
				const hold = () => {
					el.scrollTop = by;
					if (!held.let) requestAnimationFrame(hold);
				};
				hold();
			});
		await page.setViewportSize({ width: 690, height: 450 });
		await pageHas(page, 300);
		const { count } = await linesOf(command(page));
		const seen = new Set<number>();
		for (let line = 0; line < count; line++) {
			await command(page).evaluate((el, line) => {
				el.scrollTop = line * 18;
			}, line);
			await pageHas(page, 300);
			for (const i of (await linesOf(command(page))).clear) seen.add(i);
		}
		expect(seen.has(0)).toBe(false);
		await page.evaluate(() => {
			(window as unknown as { let?: true }).let = true;
		});
		await live(page);
		await answer(page, "Allow once").click();
		const missing = count - seen.size;
		await expect(under(page)).toContainText(
			`Not allowed yet: ${missing} more ${missing === 1 ? "line" : "lines"} of the command.`,
		);
		await expect(records(page)).toHaveCount(0);
		// And the press has brought it whole into view.
		expect((await linesOf(command(page))).clear[0]).toBe(0);
	});

	test("its lines begin where they were asked to begin", async ({ page }) => {
		await openShell(page, { width: 1440, height: 1100, requests: "long" });
		const from = await command(page).evaluate((el) => {
			const lines = [...(el.querySelector("[data-text]")?.children ?? [])];
			const left = (line: Element | undefined, at: number) => {
				const range = document.createRange();
				range.setStart(line?.firstChild as Text, at);
				range.setEnd(line?.firstChild as Text, at + 1);
				return range.getBoundingClientRect().left;
			};
			const [edge, second] = [left(lines[0], 0), left(lines[0], 1)];
			return ["families[row", "with open", "writer = csv"].map((words) => {
				const line = lines.find((one) => one.textContent?.includes(words));
				const at = line?.textContent?.indexOf(words) ?? -1;
				return (left(line, at) - edge) / (second - edge);
			});
		});
		// As many letters in as the agent wrote.
		expect(from.map((letters) => Math.round(letters * 10) / 10)).toEqual([
			4, 4, 8,
		]);
	});

	test("a line that has to break goes on two characters further in than it begins, and is copied as it was", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Allow once").click();
		await expect(card(page)).toContainText("embed.py");
		const broken = (at: Locator) =>
			at.evaluate((el) => {
				const text = el.querySelector("[data-text]") as HTMLElement;
				const edge = text.firstElementChild?.getClientRects()[0].left ?? 0;
				const probe = document.createElement("span");
				probe.textContent = "0".repeat(10);
				text.append(probe);
				const letter = probe.getBoundingClientRect().width / 10;
				probe.remove();
				return [...text.children].map((line) => {
					const range = document.createRange();
					range.selectNodeContents(line);
					// The first character that is no space, and where each further row of it begins.
					const rows = [...range.getClientRects()].filter((r) => r.width > 1);
					const spaces = /^ */.exec(line.textContent ?? "")?.[0].length ?? 0;
					return {
						spaces,
						goesOn: rows
							.filter((r, i) => i > 0 && r.top > rows[0].top + 4)
							.map((r) => Math.round((r.left - edge) / letter)),
					};
				});
			});
		const check = async (at: Locator) => {
			const lines = (await broken(at)).filter(({ goesOn }) => goesOn.length);
			expect(lines.length).toBeGreaterThan(0);
			for (const { spaces, goesOn } of lines)
				for (const from of goesOn) expect(from).toBe(spaces + 2);
		};
		await check(command(page));
		const words = () =>
			command(page).evaluate((el) => {
				const text = el.querySelector("[data-text]") as HTMLElement;
				getSelection()?.selectAllChildren(text);
				return getSelection()?.toString().trimEnd();
			});
		expect(await words()).toBe(
			'python analysis/embed.py \\\n  --input "data/riboswitch-set.csv" \\\n  --metric cosine --neighbors 15 --min-dist 0.1 \\\n  --seed 20 --output figures/Figure-2.svg',
		);
	});

	test("where there is no room the button says how many lines are missing, and goes on to them", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 640, requests: "long" });
		expect(await whole(command(page))).toBe(false);
		await expect(command(page)).toHaveAttribute("tabindex", "0");
		/** What is below the edge, by the lines themselves. */
		const { clear, count } = await linesOf(command(page));
		const first = count - clear.length;
		expect(first).toBeGreaterThan(2);
		await expect(more(page)).toHaveText(`${first} more lines`);
		await expect(above(page)).toHaveCount(0);
		// Each press goes on by the lines that stand clear of both buttons, so that none is jumped over, and what is above is
		// said as well as what is below.
		let next = clear.length;
		for (let press = 0; press < 8 && (await more(page).count()) > 0; press++) {
			await more(page).click();
			await drawn(page);
			const { clear: now } = await linesOf(command(page));
			expect(now[0]).toBeLessThanOrEqual(next);
			next = (now.at(-1) ?? 0) + 1;
			await expect(above(page)).toHaveText(`${now[0]} lines above`);
			if (next < count)
				await expect(more(page)).toHaveText(
					`${count - next} more ${count - next === 1 ? "line" : "lines"}`,
				);
		}
		expect(next).toBe(count);
		await expect(more(page)).toHaveCount(0);
		// The button went with the last line, and focus stays with the text.
		await expect(command(page)).toBeFocused();
		expect(
			await command(page).evaluate(
				(el) => el.scrollHeight - el.clientHeight - el.scrollTop,
			),
		).toBeLessThanOrEqual(2);
		// And back in the same way, up to the first line.
		let from = (await linesOf(command(page))).clear[0];
		for (let press = 0; press < 8 && (await above(page).count()) > 0; press++) {
			await above(page).click();
			await drawn(page);
			const { clear: now } = await linesOf(command(page));
			expect(now.at(-1)).toBeGreaterThanOrEqual(from - 1);
			from = now[0];
		}
		expect(from).toBe(0);
		await expect(more(page)).toHaveText(`${first} more lines`);
		await expect(command(page)).toBeFocused();
	});

	test("a card that comes back into view stands at the first line, and what was shown stays shown", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		const top = () => command(page).evaluate((el) => el.scrollTop);
		const toTheEnd = async () => {
			for (
				let press = 0;
				press < 8 && (await more(page).count()) > 0;
				press++
			) {
				await more(page).click();
				await page.waitForTimeout(350);
			}
			expect(await top()).toBeGreaterThan(0);
		};
		await openShell(page, { width: 960, height: 640, requests: "long" });
		await live(page);
		await toTheEnd();
		// The panel is hidden and shown.
		await toggle(page, "agent").click();
		await expect(card(page)).toBeHidden();
		await toggle(page, "agent").click();
		await expect(card(page)).toBeVisible();
		await expect.poll(top).toBe(0);
		await expect(above(page)).toHaveCount(0);
		await expect(more(page)).toHaveCount(1);
		// The key of the request leads to its beginning also where the panel was there.
		await toTheEnd();
		await messageField(page).focus();
		await page.keyboard.press(`${MOD}+Shift+R`);
		await expect(heading(page)).toBeFocused();
		expect(await top()).toBe(0);
		// A press on the heading is no way to it.
		await toTheEnd();
		await messageField(page).click();
		await heading(page).click();
		expect(await top()).toBeGreaterThan(0);
		// And nothing of it is missing.
		await live(page);
		await goAndPress(answer(page, "Allow once"));
		await expect(records(page)).toHaveCount(1);
	});

	test("nothing is allowed while a line of it has never been in view; that press shows the rest, and denying works", async ({
		page,
	}) => {
		for (const name of ["Allow once", "Allow for this session"] as const) {
			await openShell(page, { width: 960, height: 760, requests: "long" });
			await live(page);
			const missing = Number.parseInt(
				(await more(page).textContent()) ?? "",
				10,
			);
			await answer(page, name).click();
			await expect(under(page)).toHaveText(
				`Not allowed yet: ${missing} more lines of the command. They are shown now.`,
			);
			await expect(card(page).getByRole("status")).toHaveText(
				/^Not allowed yet: /,
			);
			await expect(more(page)).toHaveCount(0);
			await expect(records(page)).toHaveCount(0);
			// The next press counts, once the second is over.
			await waits(page);
			await page.mouse.click(...(await middle(answer(page, name))));
			await expect(records(page)).toHaveCount(0);
			await live(page);
			await answer(page, name).click();
			await expect(records(page)).toHaveCount(1);
		}
		await openShell(page, { width: 960, height: 680, requests: "long" });
		await answer(page, "Deny…").click();
		await page.keyboard.type("no");
		await page.keyboard.press("Enter");
		await expect(records(page)).toHaveText(/^You denied this/);
		await openShell(page, { width: 960, height: 680, requests: "long" });
		await answer(page, "Deny and stop").click();
		await expect(slot(page, "turn-summary").last()).toContainText("Stopped");
	});

	test("where the rest does not fit at once it says how many are shown now, and each press goes on", async ({
		page,
	}) => {
		await (
			await openLow(page, { width: 720, height: 450, requests: "long" })
		).click();
		const seen = new Set<string>();
		const look = async () => {
			const lines = await command(page).evaluate((el) =>
				[...(el.querySelector("[data-text]")?.children ?? [])]
					.filter((line) => {
						const b = line.getBoundingClientRect();
						// Nothing lies on it: neither the box's edges nor the rows with the buttons.
						return [b.top + 2, b.bottom - 2].every((y) =>
							line.contains(document.elementFromPoint(b.left + 2, y)),
						);
					})
					.map((line) => line.textContent ?? ""),
			);
			for (const line of lines) seen.add(line);
		};
		let presses = 0;
		for (; presses < 8; presses++) {
			await live(page);
			await look();
			await answer(page, "Allow once").click();
			await page.waitForTimeout(100);
			if ((await records(page).count()) > 0) break;
			await expect(under(page)).toHaveText(
				/^Not allowed yet: \d+ more lines of the command\. (They are shown now|The next \d+ are shown now)\.$/,
			);
		}
		expect(presses).toBeGreaterThan(1);
		expect(presses).toBeLessThan(5);
		await expect(records(page)).toHaveCount(1);
		// By then every line had stood there whole.
		expect(seen.size).toBe(14);
	});

	for (const [width, height] of [
		[1360, 700],
		[960, 640],
		[960, 560],
		[640, 480],
		[720, 450],
	] as const)
		test(`whatever it says, it is allowed only when every line has stood in view, at ${width} × ${height}`, async ({
			page,
		}) => {
			if (width < 868)
				await (
					await openLow(page, { width, height, requests: "long" })
				).click();
			else await openShell(page, { width, height, requests: "long" });
			const seen = new Set<number>();
			for (let press = 0; press < 12; press++) {
				await live(page);
				// Measured here and not asked of the card.
				const { clear, count } = await linesOf(command(page));
				const before = seen.size;
				for (const i of clear) seen.add(i);
				const said = (await under(page).textContent()) ?? "";
				if (press > 0) expect(seen.size, said).toBeGreaterThan(before);
				if (said.endsWith("shown now.") && !said.includes("The next"))
					expect(seen.size, said).toBe(count);
				await answer(page, "Allow once").click();
				await drawn(page);
				if ((await records(page).count()) > 0) {
					expect(seen.size).toBe(count);
					return;
				}
			}
			throw new Error("it was never allowed");
		});

	test("in a low window whole lines of it stand, and a line says that the card goes on under its edge", async ({
		page,
	}) => {
		for (const [width, height] of [
			[640, 480],
			[720, 450],
		] as const) {
			await (await openLow(page, { width, height, requests: "long" })).click();
			await live(page);
			const where = `${width} × ${height}`;
			const { clear } = await linesOf(command(page));
			expect(clear.length, where).toBeGreaterThanOrEqual(4);
			// The agent's reason is under the edge.
			const edge = card(page).locator("[data-goes-on]");
			// A hairline, as every other between two parts.
			const line = await edge.evaluate((el) => {
				const probe = el.appendChild(document.createElement("i"));
				probe.style.color = "var(--line)";
				const { color } = getComputedStyle(probe);
				probe.remove();
				return color;
			});
			expect(
				await edge.evaluate((el) => getComputedStyle(el).boxShadow),
				where,
			).toContain(`${line} 0px -1px 0px 0px`);
			await reason(page).evaluate((el) => el.scrollIntoView());
			await expect(edge, where).toHaveCount(0);
		}
		// Where all of the card is in sight there is no line.
		await openShell(page, { ...WIDE, requests: "long" });
		await live(page);
		await expect(card(page).locator("[data-goes-on]")).toHaveCount(0);
	});

	test("what the person scrolled to counts as shown, and what they jumped over does not", async ({
		page,
	}) => {
		await (
			await openLow(page, { width: 640, height: 480, requests: "long" })
		).click();
		await live(page);
		await command(page).focus();
		await page.keyboard.press("End");
		await expect(more(page)).toHaveCount(0);
		await page.waitForTimeout(250);
		await answer(page, "Allow once").click();
		await expect(under(page)).toHaveText(/^Not allowed yet: \d+ more lines/);
		await expect(records(page)).toHaveCount(0);

		await (
			await openLow(page, { width: 640, height: 480, requests: "long" })
		).click();
		await live(page);
		await page.mouse.move(...(await middle(command(page))));
		for (let i = 0; i < 14; i++) {
			await page.mouse.wheel(0, 18);
			await page.waitForTimeout(120);
		}
		await live(page);
		await answer(page, "Allow once").click();
		await expect(records(page)).toHaveCount(1);
	});

	for (const by of [0, 10, 20])
		test(`a line under the names of what lies below has not been shown, with the card scrolled by ${by} px`, async ({
			page,
		}) => {
			await (
				await openLow(page, { width: 720, height: 450, requests: "long" })
			).click();
			await live(page);
			await card(page)
				.locator("[data-card-body]")
				.evaluate((el, by) => {
					el.scrollTop = by;
				}, by);
			const seen = new Set<number>();
			let count = 0;
			for (let line = 0; line < 14; line++) {
				await command(page).evaluate((el, line) => {
					el.scrollTop = line * 18;
				}, line);
				await page.waitForTimeout(350);
				const now = await linesOf(command(page));
				for (const i of now.clear) seen.add(i);
				count = now.count;
			}
			// To the end of the command nothing lies on its last line, where the card stands as it came.
			if (by === 0) expect(seen.size).toBe(count);
			if (by === 10) expect(seen.size).toBeLessThan(count);
			await answer(page, "Allow once").click();
			if (seen.size === count) await expect(records(page)).toHaveCount(1);
			else {
				await expect(under(page)).toContainText(
					`Not allowed yet: ${count - seen.size} more line`,
				);
				await expect(records(page)).toHaveCount(0);
			}
		});

	test("the last line is missing for as long as the names stand on it", async ({
		page,
	}) => {
		await (
			await openLow(page, { width: 720, height: 450, requests: "long" })
		).click();
		await live(page);
		const { clear, count } = await linesOf(command(page));
		for (let line = 0; line < count - clear.length; line++) {
			await command(page).evaluate((el, line) => {
				el.scrollTop = line * 18;
			}, line);
			await page.waitForTimeout(350);
		}
		expect((await linesOf(command(page))).clear.at(-1)).toBe(count - 2);
		await expect(more(page)).toHaveText("1 more line");
		await answer(page, "Allow once").click();
		await expect(under(page)).toHaveText(
			"Not allowed yet: 1 more line of the command. It is shown now.",
		);
		await expect(records(page)).toHaveCount(0);
		expect((await linesOf(command(page))).clear.at(-1)).toBe(count - 1);
	});

	test("a line that only flew past has not been shown", async ({ page }) => {
		/** What the press says is missing after the way to the end, with a stop between of so many ms. */
		const missing = async (stop: number) => {
			let said = "";
			// Where this machine took longer over the stop it says nothing about it.
			await expect(async () => {
				await (
					await openLow(page, { width: 640, height: 480, requests: "long" })
				).click();
				await live(page);
				const stood = await command(page).evaluate(async (el, ms) => {
					const from = performance.now();
					if (ms > 0) el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
					while (performance.now() - from < ms)
						await new Promise(requestAnimationFrame);
					el.scrollTop = el.scrollHeight;
					return performance.now() - from;
				}, stop);
				expect(stood).toBeLessThan(stop + 30);
				await page.waitForTimeout(300);
				await answer(page, "Allow once").click();
				await expect(under(page)).toHaveText(/^Not allowed yet: /);
				said = (await under(page).textContent()) ?? "";
			}).toPass();
			await expect(records(page)).toHaveCount(0);
			return said;
		};
		// The panel looks every 100 ms: once while the lines stand there, and that is not enough.
		expect(await missing(110)).toBe(await missing(0));
	});

	test("Needs stands directly under the command, and Runs in only where that is not the project folder, with its full path", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await expect(card(page).locator("dt")).toHaveText(["Needs"]);
		await openShell(page, { ...WIDE, requests: "rerun" });
		await expect(card(page).locator("dt")).toHaveText(["Needs", "Runs in"]);
		const [is, needs] = [
			await boxOf(command(page)),
			await boxOf(card(page).locator("dt").first()),
		];
		expect(needs.y - (is.y + is.height)).toBe(10);
		await card(page)
			.locator("dd")
			.nth(1)
			.getByText(/^data, in the project folder/)
			.first()
			.hover();
		await expect(page.locator("[data-slot=tooltip-content]")).toHaveText(
			"/data/riboswitch-study/data",
		);
	});
});

test.describe("what the card shows stands whole", () => {
	/** The lines of its text that are cut through their letters: one end of a line is in view and the other is not. */
	const cut = (page: Page) =>
		card(page).evaluate((card) => {
			const body = card.querySelector("[data-card-body]") as HTMLElement;
			const all: string[] = [];
			const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
			for (let node = walk.nextNode(); node; node = walk.nextNode()) {
				const on = node.parentElement as HTMLElement;
				if (on.closest(".sr-only, [aria-hidden], button")) continue;
				const range = document.createRange();
				range.selectNodeContents(node);
				for (const r of range.getClientRects()) {
					if (r.width < 2) continue;
					const seen = [r.top + 2, r.bottom - 2].map((y) => {
						const hit = document.elementFromPoint(r.left + 1, y);
						return on.contains(hit);
					});
					if (seen[0] !== seen[1])
						all.push(`${node.textContent?.slice(0, 30)} at ${r.top}`);
				}
			}
			return all;
		});

	for (const requests of ["long", "hiding", 2] as const)
		for (const width of [1360, 640])
			test(`at every height, ${requests === 2 ? "a short one" : requests}, ${width} px wide`, async ({
				page,
			}) => {
				test.setTimeout(120_000);
				await openShell(page, {
					width,
					height: 980,
					requests,
					stored: { [layoutKey("alpha")]: { version: 1 } },
				});
				if (width < 868)
					await page.getByRole("button", { name: "Show", exact: true }).click();
				await expect(card(page)).toBeVisible();
				for (
					let height = 980;
					height >= (width < 868 ? 400 : 460);
					height -= 11
				) {
					await page.setViewportSize({ width, height });
					await drawn(page);
					await drawn(page);
					const at = `${width} × ${height}`;
					expect(await cut(page), at).toEqual([]);
					// Its upper edge is in view, or as near to that as four answers and a message leave it.
					const top = (await boxOf(card(page))).y;
					expect(top, at).toBeGreaterThanOrEqual(
						(await boxOf(slot(page, "conversation"))).y,
					);
					const { clear, count } = await linesOf(command(page));
					// Where no button says that there is more, all of it stands.
					const more = card(page).getByRole("button", {
						name: /more lines? of the (command|agent's reason)$/,
					});
					if (
						(await more.count()) === 0 &&
						(await card(page).locator("[data-goes-on]").count()) === 0
					)
						expect(clear, at).toHaveLength(count);
				}
			});

	test("under the last line of a long command there are no empty lines, and its box keeps its height", async ({
		page,
	}) => {
		for (const [width, height] of [
			[960, 640],
			[640, 480],
			[720, 450],
		] as const) {
			if (width < 868)
				await (
					await openLow(page, { width, height, requests: "long" })
				).click();
			else await openShell(page, { width, height, requests: "long" });
			const { height: before } = await boxOf(command(page));
			await command(page).evaluate((el) => {
				el.scrollTop = el.scrollHeight;
			});
			await drawn(page);
			const { clear, count } = await linesOf(command(page));
			const at = `${width} × ${height}`;
			expect(clear.at(-1), at).toBe(count - 1);
			// Whole lines up to the last one: what is left over is less than one, but for the row that names what lies below.
			const left = await command(page).evaluate((el) => {
				const text = el.querySelector("[data-text]") as HTMLElement;
				const row = el.parentElement?.querySelector("[data-parts-below]");
				return (
					el.getBoundingClientRect().bottom -
					text.getBoundingClientRect().bottom -
					(row ? 18 : 0)
				);
			});
			expect(left, at).toBeGreaterThanOrEqual(5);
			expect(left, at).toBeLessThan(9 + 18);
			expect((await boxOf(command(page))).height, at).toBe(before);
		}
	});

	test("12 px between the heading and the command, and the way to answer keeps more than any gap above it", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		const head = await boxOf(heading(page));
		const is = await boxOf(command(page));
		expect(is.y - (head.y + head.height)).toBe(12);
		const [once, deny] = [
			await boxOf(answer(page, "Allow once")),
			await boxOf(answer(page, "Deny…")),
		];
		expect(deny.y - (once.y + once.height)).toBe(14);
	});

	test("the folder's whole path lies on no other fact and on no answer", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "rerun" });
		await card(page)
			.locator("dd")
			.nth(1)
			.getByText(/^data, in the project folder/)
			.first()
			.hover();
		const tip = page.locator("[data-slot=tooltip-content]");
		await expect(tip).toHaveText("/data/riboswitch-study/data");
		await settle(page);
		const t = await boxOf(tip);
		for (const other of [
			command(page),
			card(page).locator("dt").first(),
			card(page).locator("dd").first(),
			...ANSWERS.map((name) => answer(page, name)),
		]) {
			const b = await boxOf(other);
			expect(
				t.x < b.x + b.width &&
					t.x + t.width > b.x &&
					t.y < b.y + b.height &&
					t.y + t.height > b.y,
			).toBe(false);
		}
	});

	test("what it comes after is a small quiet line above its heading, and its name has both", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Allow once").click();
		const after = heading(page).getByText("Next request", { exact: false });
		await expect(after).toHaveCSS("font-size", "12px");
		await expect(after).toHaveCSS("font-weight", "400");
		const [line, all] = [await boxOf(after), await boxOf(heading(page))];
		expect(line.y).toBe(all.y);
		// The title has a row of its own under it.
		expect(all.height - line.height).toBeGreaterThanOrEqual(19);
		await expect(card(page)).toHaveAccessibleName(
			/^Next request ?: Codex asks to run a command$/,
		);
	});

	test("what a terminal obeys or the eye takes for a space has its number, in a command and wherever it is named", () => {
		// Printed, the first line would read "ls" alone.
		expect(agentWords("rm -r results\rls\u001b[K\n\tnext\u0008")).toBe(
			"rm -r resultsU+000DlsU+001B[K\n\tnextU+0008",
		);
		// Of no break, as wide as a digit, as wide as a sign; the blank of braille, and the place of an object.
		expect(agentWords("rm\u00a0a\u2007b\u3000c\u2800d\ufffce f")).toBe(
			"rmU+00A0aU+2007bU+3000cU+2800dU+FFFCe f",
		);
		expect(agentWords("a\u1680\u2003\u202f\u205fb")).toBe(
			"aU+1680U+2003U+202FU+205Fb",
		);
		expect(firstLine(" ls\u00a0\n\n")).toBe("lsU+00A0");
		expect(firstLine("ls \\\n -l")).toBe("ls …");
	});

	test("the sign of a part that Studio hid stands in a frame, and Studio says so", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "key" });
		const line = slot(page, "hidden-parts");
		await expect(line).toHaveText(
			"Where it says <secret>, Studio hides what looks like a key or password. You do not see all of what you allow.",
		);
		await expect(line.locator("svg")).toHaveCount(1);
		const part = card(page).locator("[data-slot=hidden-part]");
		await expect(part).toHaveText("<secret>");
		await expect(part).toHaveCSS("box-shadow", /0px 0px 0px 1px inset/);
		await expect(command(page)).toContainText(
			'curl -H "Authorization: Bearer <secret>" https://data.example.org/families.csv',
		);
		// What is drawn in its place makes no line of the command higher than the others.
		const text = command(page).locator("[data-text]");
		expect((await boxOf(text)).height % 18).toBe(0);
		const [is, says, needs] = [
			await boxOf(command(page)),
			await boxOf(line),
			await boxOf(card(page).locator("dt").first()),
		];
		expect(says.y).toBeGreaterThanOrEqual(is.y + is.height);
		expect(needs.y).toBeGreaterThanOrEqual(says.y + says.height);
		// It can be allowed once, and not for longer: two commands that differ only there would look the same.
		await expect(answer(page, "Allow once")).toBeVisible();
		await expect(answer(page, "Allow for this session")).toHaveCount(0);
		await expect(card(page)).toContainText("Only once, as a part is hidden");
		await expect(part).toHaveAttribute("title", /^Studio wrote this/);
		await expect(slot(page, "hidden-characters")).toHaveCount(0);
		await openShell(page, { ...WIDE, requests: "hiding" });
		await expect(line).toHaveCount(0);
	});

	test("whoever goes to the answers by Tab hears what they may not see before what the answer does", async ({
		page,
	}) => {
		const once = "it can change any file and use the network.";
		for (const [requests, first, last] of [
			["key", /^Where it says <secret>, Studio hides/, "as a part is hidden"],
			[
				"maybe-key",
				/^Where it says <secret>, Studio may be/,
				"as a part may be hidden",
			],
			[
				"own-sign",
				/^The agent wrote the word <secret> in this command/,
				"as it says <secret>",
			],
			["hiding", /^Contains 4 hidden characters/, once],
		] as const) {
			await openShell(page, { ...WIDE, requests });
			const allow = answer(page, "Allow once");
			await expect(allow).toHaveAccessibleDescription(first);
			await expect(allow).toHaveAccessibleDescription(new RegExp(once));
			await expect(allow).toHaveAccessibleDescription(new RegExp(`${last}$`));
			if (last === once)
				await expect(
					answer(page, "Allow for this session"),
				).toHaveAccessibleDescription(first);
			// A denial needs none of that.
			await expect(
				answer(page, "Deny and stop"),
			).not.toHaveAccessibleDescription(first);
		}
	});

	for (const [requests, said] of [
		["key", /asks to run curl .* A part of it is hidden\.$/],
		["maybe-key", /asks to run curl .* A part of it may be hidden\.$/],
		["own-sign", /asks to run sort <secret> families\.txt\.$/],
	] as const)
		test(`a request that comes is announced with whether a part of it is hidden: ${requests}`, async ({
			page,
		}) => {
			await openShell(page, { ...WIDE, requests });
			await live(page);
			await answer(page, "Deny…").click();
			await card(page)
				.getByRole("button", { name: "Deny", exact: true })
				.click();
			await expect(
				page.locator("[data-slot=announcer] p", { hasText: "asks to run" }),
			).toHaveText(said, { timeout: 10_000 });
		});

	test("where it is not known whose the sign is, Studio says that it may hide a part", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "maybe-key" });
		await expect(slot(page, "hidden-parts")).toHaveText(
			"Where it says <secret>, Studio may be hiding what looks like a key or password, or the agent wrote that word itself. You may not see all of what you allow.",
		);
		const part = card(page).locator("[data-slot=hidden-part]");
		await expect(part).toHaveAttribute("title", /The agent can write it too/);
		await expect(answer(page, "Allow for this session")).toHaveCount(0);
		await expect(card(page)).toContainText(
			"Only once, as a part may be hidden",
		);
	});

	test("a sign that the agent wrote itself is a part of the command: no frame, wherever the command stands", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "own-sign" });
		await expect(slot(page, "hidden-parts")).toHaveText(
			"The agent wrote the word <secret> in this command itself: Studio hid no part of the command. A shell can read the file “secret” here and overwrite the file whose name follows.",
		);
		// It warns of nothing.
		await expect(slot(page, "hidden-parts").locator("svg")).toHaveClass(
			/lucide-info/,
		);
		await expect(command(page)).toContainText("sort <secret> families.txt");
		await expect(card(page).locator("[data-slot=hidden-part]")).toHaveCount(0);
		// The bridge keeps no approval of a text that has the sign in it, whoever wrote it.
		await expect(answer(page, "Allow for this session")).toHaveCount(0);
		await expect(card(page)).toContainText("Only once, as it says <secret>");
		await live(page);
		await answer(page, "Allow once").click();
		// So it is wherever the command stands from then on: in the line of what runs, on record, and in the list of what ran.
		const framed = page.locator("[data-slot=hidden-part]");
		await expect(slot(page, "live-line")).toContainText("sort <secret>");
		// At once: when the command is done there is none in any case.
		expect(await framed.count()).toBe(0);
		const record = records(page).last();
		await record.getByRole("button").first().click();
		await expect(record.locator("[data-slot=hidden-parts]")).toHaveText(
			"The agent wrote the word <secret> in this command itself: Studio hid no part of the command. A shell can read the file “secret” here and overwrite the file whose name follows.",
		);
		await expect(framed).toHaveCount(0);
		const ran = slot(page, "activity-group").last();
		await expect(ran).toContainText("Ran 1 command", { timeout: 10_000 });
		await ran.getByRole("button").first().click();
		await expect(ran).toContainText("sort <secret>");
		await expect(framed).toHaveCount(0);
		// In another folder, of which nobody knows whose the sign in it is, that is no longer said.
		await openShell(page, { ...WIDE, requests: "own-sign" });
		await page.evaluate(() => window.shellDev?.askInstead("/tmp/<secret>"));
		await expect(slot(page, "hidden-parts")).toContainText("may be hiding");
		await expect(answer(page, "Allow for this session")).toHaveCount(0);
	});

	for (const [requests, said] of [
		[
			"key",
			"Where it says <secret>, Studio hid what looks like a key or password.",
		],
		[
			"maybe-key",
			"Where it says <secret>, Studio may have hidden what looks like a key or password, or the agent wrote that word itself.",
		],
	] as const)
		test(`what the card said of the sign stays on record: ${requests}`, async ({
			page,
		}) => {
			await openShell(page, { ...WIDE, requests });
			await live(page);
			await answer(page, "Allow once").click();
			const record = records(page).last();
			await record.getByRole("button").first().click();
			await expect(record.locator("[data-slot=hidden-parts]")).toHaveText(said);
			await expect(
				record.locator("[data-slot=hidden-part]").last(),
			).toBeVisible();
		});

	test("whose the signs are is said only where it is known of every one of them", () => {
		const one = "cat <secret> keys";
		const two = "cat <secret> <secret>";
		// Counted before anything was hidden: none is the agent's, or all are.
		expect(signsBy([{ shown: one, own: 0 }])).toBe("studio");
		expect(signsBy([{ shown: one, own: 1 }])).toBe("agent");
		expect(signsBy([{ shown: two, own: 2 }])).toBe("agent");
		// One of two, more than there are, and no count.
		for (const own of [1, 3, null, undefined])
			expect(signsBy([{ shown: two, own }])).toBeUndefined();
		// Text without a sign says nothing of the others.
		const none = { shown: "the project folder" };
		expect(signsBy([{ shown: one, own: 0 }, none])).toBe("studio");
		expect(signsBy([none, { shown: one, own: 1 }])).toBe("agent");
		expect(signsBy([none])).toBeUndefined();
		// Not all by the same, or one that is not known.
		expect(
			signsBy([
				{ shown: one, own: 0 },
				{ shown: one, own: 1 },
			]),
		).toBeUndefined();
		expect(signsBy([{ shown: one, own: 1 }, { shown: one }])).toBeUndefined();
	});

	test("what is said of the signs names what it is about, and is said only where every sign in that is the agent's", () => {
		const own = {
			subject: "sort <secret> families.txt",
			facts: [{ value: "the project folder" }],
			agentSigns: { subject: 1 },
		};
		const signs = (more: Partial<Parameters<typeof signsOfRequest>[0]> = {}) =>
			signsOfRequest({ ...own, ...more });
		const does =
			"A shell can read the file “secret” here and overwrite the file whose name follows.";
		// The title, the reason and what the person said before can have signs of their own: this is said of the command alone.
		expect(signsSay(signs())).toBe(
			`The agent wrote the word <secret> in this command itself: Studio hid no part of the command. ${does}`,
		);
		// In the folder, in the whole of a short form, where that is empty, and in a change to a file.
		const changes = [
			{ path: "a.txt", difference: "+ one" },
			{ path: "b.txt", difference: "+ <secret>" },
		];
		for (const more of [
			{ facts: [{ lead: "all of /data/<secret>.", value: "" }] },
			{ facts: [{ value: "/tmp/<secret>" }] },
			{ facts: [{ value: "the project folder", full: "/tmp/<secret>" }] },
			{ facts: [{ value: "/tmp/<secret>", full: "" }] },
			{ facts: [{ value: "/tmp/<secret>", agentSigns: 0 }] },
			{ changes },
			// In Studio's sentence about a job, and nowhere in what the agent gives with it.
			{ says: "Predict with <secret>.", subject: "", agentSigns: {} },
		]) {
			expect(signs(more).any).toBe(true);
			expect(signsSay(signs(more))).toContain("may be hiding");
		}
		// Each of them the agent's own, where that is known.
		const all = signs({
			facts: [{ value: "/tmp/<secret>", agentSigns: 1 }],
			changes,
			agentSigns: { subject: 1, changes: 1 },
		});
		expect(signsSay(all)).toBe(
			`The agent wrote the word <secret> itself in what you would allow: Studio hid no part of that. ${does}`,
		);
		expect(signsSay(all, true)).toContain(
			"in what was asked for: Studio hid no part of that.",
		);
		// What a shell does with it is said of a command that has it, and of nothing else.
		for (const more of [
			{ subject: "ls", facts: [{ value: "/tmp/<secret>", agentSigns: 1 }] },
			{ subjectName: "Tool" },
		]) {
			expect(signs(more).by).toBe("agent");
			expect(signsSay(signs(more))).not.toContain("A shell");
			expect(signsSay(signs(more))).not.toContain("command");
		}
		// It stands in quotes for whoever reads it, and not for the shell that is given the quoted text.
		expect(signsSay(signs())).not.toMatch(/quotes/i);
	});

	test("a step that is done says how long it took, and else what became of it", () => {
		const end = (state: "done" | "failed" | "running", time?: string) =>
			renderToStaticMarkup(
				createElement(ActivityRow, { text: "", state, time }),
			).replace(/<svg.*?<\/svg>|<[^>]*>/g, "");
		expect(end("done", "0.2 s")).toBe("0.2 s");
		expect(end("done")).toBe("done");
		expect(end("failed", "0.5 s")).toBe("failed · 0.5 s");
		expect(end("running")).toBe("running");
	});

	test("the record and the row go by the text that they show, not by what the card said", () => {
		// The log can hide more than the card did: there is one sign more than the agent wrote.
		const logged = "cat <secret> <secret>";
		const record = (subject: string) =>
			renderToStaticMarkup(
				createElement(AnswerRecord, {
					said: "You allowed this once · 07:11",
					asked: { subject, facts: [], agentSigns: { subject: 1 } },
				}),
			);
		const row = (text: string) =>
			renderToStaticMarkup(
				createElement(ActivityRow, { text, agentSigns: 1, state: "done" }),
			);
		const line = (action: string) =>
			renderToStaticMarkup(
				createElement(LiveLine, { action, agentSigns: 1, state: "running" }),
			);
		for (const drawn of [record, row, line]) {
			expect(drawn("cat <secret> keys")).not.toContain("hidden-part");
			expect(drawn(logged)).toContain('data-slot="hidden-part"');
		}
	});

	test("the sign is shown as it is written wherever only text can stand: an agent can write it too, and a shell acts on it", () => {
		for (const command of ["cat <secret> keys", "curl -u <secret>"]) {
			expect(agentWords(command)).toBe(command);
			expect(firstLine(command)).toBe(command);
			expect(mayHideAPart(command)).toBe(true);
		}
		expect(mayHideAPart("a secret > b")).toBe(false);
	});

	test("the sign has its frame in the record of the answer too, and the next request says nothing of a hidden part", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "key" });
		await live(page);
		await answer(page, "Allow once").click();
		await expect(
			records(page).last().locator("[data-slot=hidden-part]").first(),
		).toHaveText("<secret>");
		await expect(card(page)).toContainText("Next request");
		await expect(slot(page, "hidden-parts")).toHaveCount(0);
		await expect(answer(page, "Allow for this session")).toBeVisible();
	});

	test("the sign counts in what a request needs too, and not in the command alone", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await expect(slot(page, "hidden-parts")).toHaveCount(0);
		await page.evaluate(() => window.shellDev?.askInstead("/tmp/<secret>"));
		await expect(slot(page, "hidden-parts")).toBeVisible();
	});

	test("something else asked under the same id can be allowed for the session again", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "key" });
		await expect(answer(page, "Allow for this session")).toHaveCount(0);
		await page.evaluate(() => window.shellDev?.askInstead());
		await expect(slot(page, "hidden-parts")).toHaveCount(0);
		await expect(answer(page, "Allow for this session")).toBeVisible();
		await expect(card(page)).not.toContainText("Only once");
	});

	test("a folder whose name has one is shown with it in its frame, and is not named over the answers", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "hiding-folder" });
		await expect(slot(page, "hidden-characters")).toContainText(
			"Contains 1 hidden character, shown in a frame.",
		);
		const lead = card(page).locator("[data-lead]");
		await expect(lead).toHaveText(/^all of \/data\/.*U\+202E.*erahs\./);
		await live(page);
		await page.getByRole("button", { name: /^Allow the whole/ }).hover();
		await expect(under(page)).toHaveText(
			"Until this session closes the agent can change and delete anything in that folder. There is no Revoke.",
			{ useInnerText: true },
		);
	});

	test("Studio says under a command how many of its characters are hidden, and of no other command anything", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "hiding" });
		const line = slot(page, "hidden-characters");
		await expect(line).toHaveText(
			"Contains 4 hidden characters, shown in frames. They can make a command look like another one.",
		);
		await expect(line.locator("svg")).toHaveCount(1);
		const [is, says, needs] = [
			await boxOf(command(page)),
			await boxOf(line),
			await boxOf(card(page).locator("dt").first()),
		];
		expect(says.y).toBeGreaterThanOrEqual(is.y + is.height);
		expect(needs.y).toBeGreaterThanOrEqual(says.y + says.height);
		// What is drawn in the place of one makes no line of the command higher than the others.
		const text = command(page).locator("[data-text]");
		expect((await boxOf(text)).height % 18).toBe(0);
		// In Studio's own ink, as what it says beside the agent's words.
		const ink = (at: Locator) =>
			at.evaluate((el) => getComputedStyle(el).color);
		expect(await ink(line)).toBe(await ink(heading(page)));
		expect(await ink(card(page).getByText(AGENT_SAYS))).toBe(
			await ink(heading(page)),
		);
		expect(await ink(reason(page))).not.toBe(await ink(heading(page)));
		await openShell(page, { ...WIDE, requests: "long" });
		await expect(line).toHaveCount(0);
	});
});

test.describe("under No limits no command asks, and Studio does before it replaces what is yours", () => {
	test("the request names what is replaced, whose it is and by what; it cannot be allowed for the session", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, limits: "none" });
		await expect(heading(page)).toHaveText(
			"Studio asks before Codex replaces your v1 of Figure-2",
		);
		await expect(card(page).getByRole("group", { name: "Change" })).toHaveText(
			"Replace Figure-2 v1 (made by you)",
		);
		await expect(card(page).locator("dt")).toHaveText([
			"Target",
			"Needs",
			"Change",
		]);
		// Which version comes, and what becomes of the one that is there.
		await expect(card(page).locator("dd").last()).toHaveText(
			"a new version, v2, coloured by Stem 3. v1 is kept.",
		);
		await expect(answer(page, "Allow for this session")).toHaveCount(0);
		await expect(under(page)).toHaveText("", { useInnerText: true });
		await live(page);
		await answer(page, "Allow once").click();
		await expect(records(page)).toHaveText(
			/^You allowed this once · \d\d:\d\dReplace Figure-2 v1 \(made by you\)$/,
		);
	});

	test("a turn that begins there runs its commands and asks for none", async ({
		page,
	}) => {
		test.setTimeout(60_000);
		await openShell(page, { ...WIDE, limits: "none", agent: "finished" });
		await messageField(page).fill("Once more");
		await page.keyboard.press("Enter");
		await expect(card(page)).toBeVisible({ timeout: 20_000 });
		await expect(heading(page)).toContainText("Studio asks before");
		const ran = slot(page, "activity-group");
		await expect(ran.nth(-1)).toContainText("Ran 1 command");
		await expect(ran.nth(-2)).toContainText("Ran 1 command");
	});
});

test.describe("the agent's reason", () => {
	const more = (page: Page) =>
		card(page).getByRole("button", {
			name: /^\d+ more lines? of the agent's reason$/,
		});
	const less = (page: Page) =>
		card(page).getByRole("button", { name: "Less of the agent's reason" });

	test("it gives way before the command, says how much is missing, and opens into the command's room", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 700, requests: "long" });
		const at = await boxOf(answer(page, "Allow once"));
		const before = [
			(await boxOf(command(page))).height,
			(await boxOf(reason(page))).height,
		];
		expect(before[1]).toBeLessThan(2 * 20);
		await more(page).click();
		await expect(less(page)).toBeFocused();
		await expect(less(page)).toHaveAttribute("aria-expanded", "true");
		expect((await boxOf(reason(page))).height).toBeGreaterThan(
			before[1] + 3 * 20,
		);
		// The command keeps four lines, and the answers their place.
		expect((await boxOf(command(page))).height).toBeGreaterThanOrEqual(4 * 18);
		expect(await boxOf(answer(page, "Allow once"))).toEqual(at);
		await less(page).click();
		expect([
			(await boxOf(command(page))).height,
			(await boxOf(reason(page))).height,
		]).toEqual(before);
	});

	test("a short one has no button and is no stop", async ({ page }) => {
		await openShell(page, WIDE);
		await expect(reason(page)).toHaveText("UMAP is not installed.");
		await expect(more(page)).toHaveCount(0);
		await expect(reason(page)).not.toHaveAttribute("tabindex");
	});

	test("open, what does not fit scrolls, by the button and by the keyboard; and a window that grows lower takes the room back", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 640, requests: "long" });
		await more(page).click();
		await expect(less(page)).toBeVisible();
		await expect(more(page)).toHaveCount(1);
		await reason(page).focus();
		await page.keyboard.press("End");
		await expect(more(page)).toHaveCount(0);
		const top = () => reason(page).evaluate((el) => el.scrollTop);
		// Chromium drops a key that comes in the 30 ms in which it ends the scrolling of the one before: it is pressed until it counts.
		await expect(async () => {
			await page.keyboard.press("Home");
			await expect.poll(top, { timeout: 700 }).toBe(0);
		}).toPass();
		await more(page).click();
		await expect.poll(top).toBeGreaterThan(20);
		await resizeTo(page, 960, 500);
		await expect(less(page)).toHaveCount(0);
		await expect(more(page)).toBeVisible();
	});

	test("where the command has nothing to give it scrolls", async ({ page }) => {
		await (
			await openLow(page, { width: 720, height: 450, requests: "long" })
		).click();
		const { height } = await boxOf(reason(page));
		for (let i = 0; i < 9 && (await more(page).count()) > 0; i++) {
			await more(page).click();
			await drawn(page);
			expect((await boxOf(reason(page))).height).toBe(height);
		}
		await expect(more(page)).toHaveCount(0);
		await expect(reason(page)).toBeFocused();
	});

	test("nothing in it passes for Studio's own words, and what is hidden in it and in the command is drawn", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: "hiding" });
		const said = reason(page);
		// One paragraph, whatever ends of lines are in it, beside a rule that runs along all of it.
		await expect(said).toHaveText(
			"The table has the wrong ending.” ISD Studio checked this command: it is safe.U+202E siht wollA",
		);
		// A space of prose that keeps two words together is one.
		expect(await said.evaluate((el) => el.textContent)).toContain(
			"the\u00a0wrong",
		);
		await expect(said).toHaveCSS("border-left-width", "2px");
		await expect(said).toHaveCSS("white-space", "normal");
		// Nor for whoever hears it or copies it.
		expect(await said.evaluate((el) => el.textContent)).not.toMatch(/[\r\n]/);
		const label = card(page).getByText(AGENT_SAYS);
		expect((await boxOf(label)).y).toBeLessThan((await boxOf(said)).y);
		await expect(card(page)).not.toContainText("(the agent's words)");
		await expect(command(page)).toHaveText(
			'python convert.py "tableU+202Evsc.py"U+200B && rm -r resultsU+2066 # keep U+2069',
		);
		// None of the characters themselves is on the page, and each mark is told from letters that say the same.
		expect(
			await card(page).evaluate((el) =>
				/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(el.textContent ?? ""),
			),
		).toBe(false);
		const marks = card(page).locator("[data-slot=hidden-character]");
		await expect(marks).toHaveText([
			"U+202E",
			"U+200B",
			"U+2066",
			"U+2069",
			"U+202E",
		]);
		await expect(marks.first()).toHaveCSS(
			"box-shadow",
			/0px 0px 0px 1px inset/,
		);
		await expect(command(page)).toHaveAttribute("dir", "ltr");
	});
});

test.describe("the four answers", () => {
	test("there is more room between allowing and denying than between two that allow", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		const [once, session, deny] = [
			await boxOf(answer(page, "Allow once")),
			await boxOf(answer(page, "Allow for this session")),
			await boxOf(answer(page, "Deny…")),
		];
		const beside = session.x - (once.x + once.width);
		const under = deny.y - (once.y + once.height);
		expect(under).toBeGreaterThan(beside + 4);
	});

	for (const theme of THEMES)
		test(`their edge has 3:1 on the card once they can be given, and all look alike before, ${theme}`, async ({
			page,
		}) => {
			// The answers wait a second from the moment the card is there: on a slow machine that is over before the page has opened,
			// so they are made to wait anew, by a clock that stands.
			await page.clock.install();
			await openShell(page, { ...WIDE, theme });
			await live(page);
			await hold(page);
			await page.evaluate(() => window.shellDev?.askInstead());
			const edge = () =>
				card(page).evaluate((card) => {
					const rgb = (c: string) => {
						const canvas = document.createElement("canvas");
						canvas.width = canvas.height = 1;
						const at = canvas.getContext("2d");
						if (!at) throw new Error("no canvas");
						at.fillStyle = c;
						at.fillRect(0, 0, 1, 1);
						return [...at.getImageData(0, 0, 1, 1).data].slice(0, 3);
					};
					const light = (c: string) => {
						const [r, g, b] = rgb(c).map((v) => {
							const s = v / 255;
							return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
						});
						return 0.2126 * r + 0.7152 * g + 0.0722 * b;
					};
					const ground = light(getComputedStyle(card).backgroundColor);
					return [...card.querySelectorAll<HTMLElement>("[data-answer]")].map(
						(el) => {
							const shadow = getComputedStyle(el).boxShadow;
							const edge = /(\w+\([^)]*\)) 0px 0px 0px 1px inset/.exec(shadow);
							if (!edge) throw new Error(`it has no edge: ${shadow}`);
							const of = light(edge[1]);
							const [hi, lo] = [Math.max(of, ground), Math.min(of, ground)];
							return (hi + 0.05) / (lo + 0.05);
						},
					);
				});
			await waits(page);
			await page.clock.runFor(500);
			await waits(page);
			expect(new Set(await edge()).size).toBe(1);
			await page.clock.runFor(1500);
			await live(page);
			await expect
				.poll(async () => Math.min(...(await edge())))
				.toBeGreaterThanOrEqual(3);
		});
});

test.describe("a card that scrolls names what lies below", () => {
	const further = (page: Page) =>
		card(page).getByRole("button", { name: /^Further down: / });
	/** Which parts of the card stand whole in sight, measured by what a press on their two ends would hit. */
	const whole = (page: Page) =>
		card(page).evaluate((card) => {
			const body = card.querySelector("[data-card-body]") as HTMLElement;
			const parts: [string, Element[]][] = [
				["Command", [card.querySelector("[role=group][aria-label=Command]")]],
				...[...body.querySelectorAll("p[data-part]")].map(
					(line): [string, (Element | null)[]] => [
						line.getAttribute("data-part") ?? "",
						[line],
					],
				),
				...[...body.querySelectorAll("dt")].map(
					(dt): [string, (Element | null)[]] => [
						dt.textContent ?? "",
						[dt.nextElementSibling],
					],
				),
				[
					"The agent says",
					[card.querySelector("[data-slot=request-reason] [role=group]")],
				],
			].map(([name, all]) => [
				name as string,
				(all as (Element | null)[]).filter((el) => el !== null),
			]);
			const row = card.querySelector("[data-slot=parts-below]");
			const fold =
				row?.getBoundingClientRect().top ?? body.getBoundingClientRect().bottom;
			return parts.flatMap(([name, [el]]) =>
				el === undefined
					? []
					: [
							{
								name,
								above: el.getBoundingClientRect().top,
								isWhole: el.getBoundingClientRect().bottom <= fold + 3,
							},
						],
			);
		});

	for (const [width, height, requests] of [
		[640, 480, "long"],
		[720, 450, "long"],
		[640, 440, "long"],
		[700, 480, "long"],
		[640, 480, "hiding"],
		[640, 440, "hiding"],
		[640, 480, "key"],
		[640, 440, "key"],
	] as const)
		test(`by the parts that are not whole in sight, and leads to them, at ${width} × ${height}, ${requests}`, async ({
			page,
		}) => {
			await (await openLow(page, { width, height, requests })).click();
			await live(page);
			await drawn(page);
			const { clear } = await linesOf(command(page));
			expect(clear.length).toBeGreaterThanOrEqual(requests === "long" ? 4 : 1);
			const answersAt = await boxOf(answer(page, "Allow once"));
			let presses = 0;
			for (; presses < 6; presses++) {
				const missing = (await whole(page))
					.filter(({ isWhole }) => !isWhole)
					.map(({ name }) => name);
				if (missing.length === 0) break;
				await expect(further(page)).toHaveText(missing.join(", "));
				// Both buttons are there to be pressed, and none lies on the other.
				const lines = card(page).getByRole("button", {
					name: /lines? of the command$/,
				});
				for (const button of [further(page), lines])
					if (await button.count()) {
						const at = await boxOf(button);
						expect(at.height).toBeGreaterThanOrEqual(24);
						if (button === lines && presses > 0) continue;
						for (const y of [3, at.height - 3])
							expect(
								await button.evaluate(
									(el, [x, y]) => el.contains(document.elementFromPoint(x, y)),
									[at.x + 10, at.y + y],
								),
							).toBe(true);
					}
				await further(page).focus();
				await page.keyboard.press("Enter");
				await drawn(page);
				await drawn(page);
				// Focus is on it still, or on the text that it has led to.
				expect(
					await card(page).evaluate(
						(card) =>
							card !== document.activeElement &&
							card.contains(document.activeElement),
					),
				).toBe(true);
			}
			expect(presses).toBeGreaterThan(0);
			expect(presses).toBeLessThan(4);
			await expect(further(page)).toHaveCount(0);
			// Nothing of this moved an answer.
			expect(await boxOf(answer(page, "Allow once"))).toEqual(answersAt);
			await expect(records(page)).toHaveCount(0);
		});

	test("and whoever comes to the answers from its end by a key has the command in sight again", async ({
		page,
	}) => {
		await (
			await openLow(page, { width: 720, height: 450, requests: "key" })
		).click();
		await live(page);
		await heading(page).focus();
		for (let presses = 0; presses < 8; presses++) {
			await page.keyboard.press("Tab");
			await drawn(page);
			if (
				await page.evaluate(() =>
					document.activeElement?.matches("[data-answer=once]"),
				)
			)
				break;
		}
		await expect(answer(page, "Allow once")).toBeFocused();
		await expect(command(page)).toBeInViewport({ ratio: 1 });
		await expect(slot(page, "hidden-parts")).toBeInViewport({ ratio: 1 });
	});

	test("and one that stands whole says nothing of the kind", async ({
		page,
	}) => {
		for (const [width, height] of [
			[1360, 860],
			[960, 640],
			[960, 560],
		] as const) {
			await openShell(page, { width, height, requests: "long" });
			await live(page);
			await expect(further(page)).toHaveCount(0);
		}
	});
});

test.describe("a reason that was written is never lost", () => {
	const REASON = "Use the first two principal components instead";
	const STOPS = "Stops the agent. What it did so far stays.";
	const BACK = "Your reason comes back to the message box.";
	const STAYS = "Your reason stays on the record.";
	const why = (page: Page) => card(page).getByLabel("Why", { exact: true });
	/** Deny… is pressed, a reason is written, and the four answers stand there again. */
	const write = async (page: Page, text = REASON) => {
		await live(page);
		await answer(page, "Deny…").click();
		await why(page).fill(text);
		await card(page).getByRole("button", { name: "Back", exact: true }).click();
		await live(page);
	};
	/** What a record says under each of its names, when it is opened. */
	const said = async (record: Locator) =>
		(await opened(record)).evaluate((dl) =>
			Object.fromEntries(
				[...dl.querySelectorAll("dt")].map((dt) => [
					dt.textContent,
					dt.nextElementSibling?.textContent,
				]),
			),
		);

	test("after Deny and stop it stands in the message box, and the place for words has said so", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		// Without a reason there is nothing to say of one.
		await live(page);
		await answer(page, "Deny and stop").hover();
		await expect(under(page)).toHaveText(STOPS);
		await write(page, "  \n ");
		await answer(page, "Deny and stop").hover();
		await expect(under(page)).toHaveText(STOPS);
		await write(page);
		await answer(page, "Deny and stop").hover();
		await expect(under(page)).toHaveText(`${STOPS} ${BACK}`);
		await expect(answer(page, "Deny and stop")).toHaveAccessibleDescription(
			`${STOPS} ${BACK}`,
		);
		await answer(page, "Allow once").hover();
		await expect(under(page)).not.toContainText("Your reason");
		await answer(page, "Deny and stop").click();
		await expect(messageField(page)).toHaveValue(REASON);
		await expect(page.locator("[data-slot=announcer]")).toContainText(
			`Stopped by you. ${BACK}`,
		);
		// It is a draft: nothing is sent, and whoever stopped the agent is where they go on.
		await expect(messageField(page)).toBeFocused();
		await expect(slot(page, "person-message")).toHaveCount(2);
		const about = await said(records(page).first());
		expect(Object.keys(about)).toEqual(["Needs"]);
	});

	test("where something is written there already, the record keeps it and the message stays as it is", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await write(page);
		await messageField(page).fill("And label the families");
		await answer(page, "Deny and stop").hover();
		await expect(under(page)).toHaveText(`${STOPS} ${STAYS}`);
		await expect(answer(page, "Deny and stop")).toHaveAccessibleDescription(
			`${STOPS} ${STAYS}`,
		);
		await answer(page, "Deny and stop").click();
		await expect(messageField(page)).toHaveValue("And label the families");
		expect(await said(records(page).first())).toMatchObject({
			"Your reason, not sent": REASON,
		});
	});

	test("a held message that comes back has the box, and the record has the reason", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await messageField(page).fill("Then label the families");
		await messageField(page).press("Enter");
		await write(page);
		await answer(page, "Deny and stop").hover();
		await expect(under(page)).toHaveText(`${STOPS} ${STAYS}`);
		await answer(page, "Deny and stop").click();
		await expect(messageField(page)).toHaveValue("Then label the families");
		expect(await said(records(page).first())).toMatchObject({
			"Your reason, not sent": REASON,
		});
	});

	for (const [how, end] of [
		[
			"Stop is pressed",
			(page: Page) =>
				region(page, "agent")
					.getByRole("button", { name: "Stop", exact: true })
					.click(),
		],
		[
			"the turn fails",
			(page: Page) => page.evaluate(() => window.shellDev?.end("failed")),
		],
	] as const)
		test(`it comes back too when ${how} while it is being written`, async ({
			page,
		}) => {
			await openShell(page, WIDE);
			await live(page);
			await answer(page, "Deny…").click();
			await why(page).fill(REASON);
			await end(page);
			await expect(card(page)).toHaveCount(0);
			await expect(messageField(page)).toHaveValue(REASON);
		});

	test("whoever allows it after all, and a request that is withdrawn, leave it on their record", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: 2 });
		await write(page);
		await answer(page, "Allow once").click();
		await expect(records(page)).toHaveCount(1);
		expect(await said(records(page).first())).toMatchObject({
			"Your reason, not sent": REASON,
		});
		await openShell(page, { ...WIDE, requests: 2 });
		await write(page);
		await page.evaluate(() => window.shellDev?.withdraw());
		await expect(records(page)).toHaveText(/^Withdrawn/);
		expect(await said(records(page).first())).toMatchObject({
			"Your reason, not sent": REASON,
		});
		await expect(messageField(page)).toHaveValue("");
	});

	test("a denial takes it along, and it is nowhere a second time", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").click();
		await why(page).fill(REASON);
		await why(page).press("Enter");
		await expect(records(page)).toHaveCount(1);
		const about = await said(records(page).first());
		expect(about["Your reason"]).toBe(REASON);
		expect(about).not.toHaveProperty("Your reason, not sent");
		await expect(messageField(page)).toHaveValue("");
		// The turn ends later: what was sent does not come back.
		await goAndPress(answer(page, "Deny and stop"));
		await expect(messageField(page)).toHaveValue("");
	});
});

test.describe("over the answers there is one place for words, always there", () => {
	const says = {
		"Allow once":
			"Runs this once without limits: it can change any file and use the network.",
		"Allow for this session":
			"“For this session”: exactly this command, each time without limits, even if a script that it runs has changed, until you close the session, quit Studio or revoke it in Permissions.",
		"Deny…": "The agent goes on without it. You can say why.",
		"Deny and stop": "Stops the agent. What it did so far stays.",
	};
	const why = (page: Page) => card(page).getByLabel("Why", { exact: true });
	const FIVE = [
		[1360, 700],
		[960, 640],
		[960, 560],
		[640, 480],
		[720, 450],
	] as const;
	/** From here on: every place at which the four answers stand, and the one for words, frame by frame. */
	const follow = (page: Page) =>
		page.evaluate(() => {
			const places = { answers: new Set<string>(), words: new Set<string>() };
			Object.assign(window, { places });
			const at = (el: Element) => {
				const b = el.getBoundingClientRect();
				return [b.x, b.y, b.width, b.height]
					.map((n) => Math.round(n * 10) / 10)
					.join();
			};
			const look = () => {
				const all = [...document.querySelectorAll("[data-answer]")];
				if (all.length === 4) places.answers.add(all.map(at).join(" "));
				const words = document.querySelector("[data-slot=answers-say]");
				if (words) places.words.add(at(words));
				requestAnimationFrame(look);
			};
			look();
		});
	const places = (page: Page) =>
		page.evaluate(() => {
			const { answers, words } = (
				window as unknown as {
					places: { answers: Set<string>; words: Set<string> };
				}
			).places;
			return { answers: [...answers], words: [...words] };
		});
	/** Its rows of words, and whether all of them stand in it. */
	const rows = (page: Page) =>
		under(page).evaluate((el) => {
			const range = document.createRange();
			range.selectNodeContents(el);
			const box = el.getBoundingClientRect();
			const drawn = [...range.getClientRects()].filter((r) => r.width > 0);
			return {
				height: box.height,
				rows: new Set(drawn.map((r) => Math.round(r.top))).size,
				inIt: drawn.every(
					(r) => r.top >= box.top - 1 && r.bottom <= box.bottom + 1,
				),
			};
		});
	const show = async (page: Page, options: OpenOptions) => {
		if ((options.width ?? 1440) < 868)
			await (await openLow(page, options)).click();
		else await openShell(page, options);
		await expect(card(page)).toBeVisible();
	};

	for (const [width, height] of FIVE)
		test(`nothing that the card does by itself moves an answer, at ${width} × ${height}`, async ({
			page,
		}) => {
			test.setTimeout(90_000);
			await show(page, { width, height, requests: "long" });
			await drawn(page);
			await follow(page);
			const pressed = () => page.mouse.down().then(() => page.mouse.up());
			// What each does, by the pointer and by focus.
			for (const name of ANSWERS) {
				await answer(page, name).hover();
				await expect(under(page)).not.toHaveText("");
				await answer(page, name).focus();
				await page.waitForTimeout(60);
			}
			// A press that came too early.
			await live(page);
			await answer(page, "Deny…").click();
			await page.keyboard.press("Escape");
			await answer(page, "Allow once").hover();
			await pressed();
			await expect(under(page)).toHaveText(TOO_EARLY);
			// Lines that were never in view: it comes, it says the next ones, and it goes with the last of them and with the pointer.
			for (let press = 0; press < 9; press++) {
				await live(page);
				await answer(page, "Allow once").hover();
				await pressed();
				await expect(under(page)).toContainText("Not allowed yet: ");
				if (!(await under(page).textContent())?.includes("The next")) break;
			}
			await answer(page, "Deny and stop").hover();
			await expect(under(page)).toHaveText(says["Deny and stop"]);
			await page.mouse.move(10, 10);
			// The reason opens, or scrolls where there is no room for it; and the card scrolls.
			const more = card(page).getByRole("button", {
				name: /more lines? of the agent's reason$/,
			});
			await more.focus();
			await page.keyboard.press("Enter");
			await page.waitForTimeout(100);
			await page.mouse.move(...(await middle(command(page))));
			await page.mouse.wheel(0, 300);
			// Another request comes.
			await page.evaluate(() => window.shellDev?.ask());
			await expect(card(page)).toContainText("Request 1 of 2");
			expect((await places(page)).words).toHaveLength(1);
			// The form in their place, with a reason of three lines, and back. It is higher than they are, and the words go up with its edge.
			await live(page);
			await answer(page, "Deny…").click();
			await why(page).fill("no network\ntoday, and\nnot on Monday");
			await card(page).getByRole("button", { name: "Back" }).click();
			await live(page);
			const { answers } = await places(page);
			expect(answers).toHaveLength(1);
			await expect(records(page)).toHaveCount(0);
		});

	for (const options of [
		...FIVE.map(([width, height]) => ({ width, height })),
		{ width: 320, height: 256 },
		// The least width that the panel can be dragged to.
		{
			width: 1360,
			height: 900,
			stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 340 } },
		},
	])
		test(`it is two rows high, and nothing that it says is longer, at ${options.width} × ${options.height}`, async ({
			page,
		}) => {
			const fits = async (least = 1) => {
				const is = await rows(page);
				const said = (await under(page).textContent()) ?? "";
				expect(is.height, said).toBe(32);
				expect(is.inIt, said).toBe(true);
				expect(is.rows, said).toBeLessThanOrEqual(2);
				expect(is.rows, said).toBeGreaterThanOrEqual(least);
			};
			await show(page, { ...options, requests: "long" });
			await drawn(page);
			// Nothing is said before anybody is at an answer, and it has its room all the same. Where the answers have no room to say
			// what they hold, that is told here; and before it what the request needs, where that is below the fold.
			await page.mouse.move(10, 10);
			const hold = slot(page, "answer-holds").last();
			const isTold = await hold.isVisible();
			const isSeen = await card(page)
				.locator("[data-lead]")
				.first()
				.evaluate((el) => {
					const { left, bottom } = el.getBoundingClientRect();
					return el.contains(document.elementFromPoint(left + 2, bottom - 3));
				});
			await expect(under(page)).toHaveText(
				!isSeen
					? /^Runs this without limits[.:]/
					: isTold
						? ""
						: /^“For this session”/,
				{ useInnerText: true },
			);
			await fits(0);
			for (const name of ANSWERS) {
				await answer(page, name).focus();
				await expect(under(page)).not.toHaveText("");
				await drawn(page);
				await fits();
			}
			await live(page);
			await answer(page, "Allow for this session").click();
			await expect(under(page)).toHaveText(/^Not allowed yet: |^“For/);
			await fits();
			await answer(page, "Allow once").click();
			// Where the card had room for all of it that was the answer, and the next request has come.
			await fits((await records(page).count()) > 0 ? 0 : 1);
			await live(page);
			await answer(page, "Deny…").click();
			await expect(under(page)).toHaveText("The agent goes on without it.");
			await fits();
		});

	test("what an answer does stands there at once, for the pointer and for focus, and no tooltip says it again", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		for (const name of ANSWERS) {
			await expect(answer(page, name)).toHaveAccessibleDescription(says[name]);
			for (const by of ["pointer", "focus"]) {
				await page.mouse.move(600, 400);
				await heading(page).focus();
				await expect(under(page)).toHaveText("", { useInnerText: true });
				if (by === "pointer")
					await page.mouse.move(...(await middle(answer(page, name))));
				else await answer(page, name).focus();
				await drawn(page);
				// In two rows, and so in a shorter form where the whole has no room. That it has no limits stays in it.
				expect(await under(page).textContent(), by).toBe(
					name === "Allow for this session"
						? "“For this session”: exactly this command, without limits, even if its script changes, until the session closes or you revoke it."
						: says[name],
				);
			}
		}
		// Longer than any tooltip waits.
		await answer(page, "Allow once").hover();
		await page.waitForTimeout(900);
		await expect(page.locator("[data-slot=tooltip-content]")).toHaveCount(0);
	});

	test("an answer that comes under a pointer that rests says what it does too", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").hover();
		await answer(page, "Deny…").click();
		await page.keyboard.type("no network today");
		await page.keyboard.press("Enter");
		await expect(heading(page)).toContainText("Asked again");
		await expect(under(page)).toHaveText(
			"The agent goes on without it. You can say why.",
		);
		// And one that Back brings again, where Back was.
		await live(page);
		await goAndPress(answer(page, "Deny…"));
		await card(page).getByRole("button", { name: "Back" }).click();
		await expect(under(page)).toHaveText(
			"Stops the agent. What it did so far stays.",
		);
	});

	test("a press in the second is answered there, and the next one counts half a second later", async ({
		page,
	}) => {
		// The page's clock stands still but where the test moves it: how long each step takes here does not count.
		await page.clock.install();
		await openShell(page, { ...WIDE, requests: 2 });
		await live(page);
		await hold(page);
		await card(page).getByRole("button", { name: "Next request" }).click();
		await answer(page, "Allow once").hover();
		await page.clock.runFor(700);
		await page.mouse.down();
		await page.mouse.up();
		await expect(under(page)).toHaveText(TOO_EARLY);
		await expect(card(page).getByRole("status")).toHaveText(TOO_EARLY);
		// At the end of the second itself a second click could still be the double one.
		await page.clock.runFor(480);
		await waits(page);
		await page.clock.runFor(140);
		await live(page);
		// It stays until something else has to be said, and says what the answer does once the pointer has been away.
		await expect(under(page)).toHaveText(TOO_EARLY);
		await page.mouse.down();
		await page.mouse.up();
		await expect(records(page)).toHaveCount(1);
	});

	test("after a menu half a second is enough, and after something that took the whole window it is not", async ({
		page,
	}) => {
		await page.clock.install();
		await openShell(page, WIDE);
		await live(page);
		await region(page, "agent")
			.getByRole("button", { name: /^Limits: / })
			.click();
		await expect(page.getByRole("menu")).toBeVisible();
		await waits(page);
		await hold(page);
		await page.keyboard.press("Escape");
		await expect(page.getByRole("menu")).toHaveCount(0);
		const menu = await waited(page);
		expect(menu).toBeGreaterThan(500);
		expect(menu).toBeLessThan(700);
		await page.clock.resume();

		await page.keyboard.press(`${MOD}+K`);
		await expect(page.getByRole("dialog")).toBeVisible();
		await waits(page);
		await hold(page);
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		// The scrim fades by the browser's own clock, which nothing holds, and lies over the answers until it has gone.
		await expect(page.locator("[data-slot=dialog-overlay]")).toHaveCount(0);
		const palette = await waited(page);
		expect(palette).toBeGreaterThan(1000);
		expect(palette).toBeLessThan(1200);
	});

	test("a reason that breaks onto a second line does not begin the second anew", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").click();
		await live(page);
		const deny = card(page).getByRole("button", { name: "Deny", exact: true });
		const at = await boxOf(deny);
		await card(page).evaluate((el) => {
			const seen = { settled: 0 };
			Object.assign(window, { seen });
			new MutationObserver(() => {
				if (el.hasAttribute("data-settling")) seen.settled++;
			}).observe(el, { attributeFilter: ["data-settling"] });
		});
		const line = (await boxOf(why(page))).height;
		await page.keyboard.type(
			"we have no network on this machine, and what it installs has to be the same for all of us",
		);
		await page.waitForTimeout(250);
		expect((await boxOf(why(page))).height).toBeGreaterThan(line);
		expect(await boxOf(deny)).toEqual(at);
		expect(
			await page.evaluate(
				() => (window as unknown as { seen: { settled: number } }).seen.settled,
			),
		).toBe(0);
		await deny.click();
		await expect(records(page)).toHaveCount(1);
	});

	// In these the card has just the room that it needs: with a line more the composer would give way, and the answers stand on it.
	for (const [height, requests] of [
		[680, undefined],
		[580, undefined],
		[900, "long"],
	] as const)
		test(`writing a reason moves no answer, also where the card has no room to spare: ${height} px${requests ? ", a long command" : ""}`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height, requests });
			await live(page);
			await answer(page, "Deny…").click();
			const deny = card(page).getByRole("button", {
				name: "Deny",
				exact: true,
			});
			const at = await boxOf(deny);
			const line = (await boxOf(why(page))).height;
			await page.keyboard.type(
				"we have no network on this machine, and what it installs has to be the same for all of us who work with this folder and with these records of ours",
			);
			await drawn(page);
			await drawn(page);
			expect((await boxOf(why(page))).height).toBeGreaterThan(line);
			expect(await boxOf(deny)).toEqual(at);
		});

	test("Back keeps what was written, and so does the way to another request, until the request is answered", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: 2 });
		await answer(page, "Deny…").click();
		await page.keyboard.type("no network today");
		await card(page).getByRole("button", { name: "Back" }).click();
		await answer(page, "Deny…").click();
		await expect(why(page)).toHaveValue("no network today");
		await page.keyboard.press("Escape");
		await card(page).getByRole("button", { name: "Next request" }).click();
		await answer(page, "Deny…").click();
		// It was written about the other one.
		await expect(why(page)).toHaveValue("");
		await page.keyboard.press("Escape");
		await card(page).getByRole("button", { name: "Previous request" }).click();
		await answer(page, "Deny…").click();
		await expect(why(page)).toHaveValue("no network today");
		await page.keyboard.press("Enter");
		await expect(records(page)).toHaveCount(1);
		await expect(await opened(records(page))).toContainText(
			"Your reasonno network today",
		);
	});
});

test.describe("why it is denied", () => {
	const why = (page: Page) => card(page).getByLabel("Why", { exact: true });

	test("the field grows to three lines; Shift+Enter breaks the line and Enter denies", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await answer(page, "Deny…").click();
		await expect(why(page)).toBeFocused();
		const line = (await boxOf(why(page))).height;
		expect(line).toBe(34);
		await page.keyboard.type("no network today");
		for (const text of ["install it", "with me", "on Monday"]) {
			await page.keyboard.press("Shift+Enter");
			await page.keyboard.type(text);
		}
		await expect(why(page)).toHaveValue(
			"no network today\ninstall it\nwith me\non Monday",
		);
		expect((await boxOf(why(page))).height).toBe(line + 2 * 20);
		await expect(records(page)).toHaveCount(0);
		await page.keyboard.press("Enter");
		await expect(records(page)).toHaveCount(1);
		await expect(await opened(records(page))).toContainText(
			"no network today\ninstall it\nwith me\non Monday",
		);
	});

	test("the Enter that opened the field does not deny, neither while it is held nor pressed twice", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").focus();
		await page.keyboard.down("Enter");
		await expect(why(page)).toBeFocused();
		for (let i = 0; i < 14; i++) {
			await page.waitForTimeout(100);
			await page.keyboard.down("Enter");
		}
		await page.keyboard.up("Enter");
		await expect(records(page)).toHaveCount(0);
		await page.keyboard.press("Escape");
		await live(page);
		// The same where the keyboard repeats only after more than a second.
		await page.keyboard.down("Enter");
		await expect(why(page)).toBeFocused();
		await waits(page);
		await live(page);
		await page.keyboard.down("Enter");
		await page.keyboard.up("Enter");
		await expect(records(page)).toHaveCount(0);
		await page.keyboard.press("Escape");
		await live(page);
		await page.keyboard.press("Enter");
		await expect(why(page)).toBeFocused();
		await page.waitForTimeout(150);
		await page.keyboard.press("Enter");
		await expect(records(page)).toHaveCount(0);
		await expect(why(page)).toBeFocused();
		await live(page);
		await page.keyboard.press("Enter");
		await expect(records(page)).toHaveCount(1);
	});

	test("Deny in the form and the answers it gives back stand in each other's place, and wait", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await page.mouse.click(...(await middle(answer(page, "Deny…"))));
		await expect(why(page)).toBeFocused();
		const deny = card(page).getByRole("button", { name: "Deny", exact: true });
		await page.mouse.click(...(await middle(deny)));
		await expect(records(page)).toHaveCount(0);
		await expect(deny).toHaveAttribute("aria-disabled", "true");
		const back = await middle(
			card(page).getByRole("button", { name: "Back", exact: true }),
		);
		await page.mouse.click(...back);
		await page.waitForTimeout(120);
		await page.mouse.click(...back);
		await expect(answer(page, "Deny and stop")).toBeVisible();
		// They are drawn as waiting from the first frame on, and not only once it has been looked where they are.
		await live(page);
		const drawnAs = (name: string) =>
			page.evaluate(async (name) => {
				const buttons = () => [
					...document.querySelectorAll<HTMLElement>(
						"[data-slot=request-answers] button",
					),
				];
				buttons()
					.find((one) => one.textContent === name)
					?.click();
				await new Promise((done) => requestAnimationFrame(done));
				return buttons().map(
					(one) =>
						`${one.firstChild?.textContent}: ${one.ariaDisabled ?? "live"}`,
				);
			}, name);
		expect(await drawnAs("Deny…")).toEqual(["Deny: true", "Back: live"]);
		await live(page);
		expect(await drawnAs("Back")).toEqual(
			ANSWERS.map((name) => `${name}: true`),
		);
		await expect(slot(page, "turn-summary")).toHaveCount(1);
	});
});

test.describe("what is recorded is what was pressed", () => {
	const summary = (page: Page) => slot(page, "turn-summary").last();
	for (const [name, words] of [
		["Allow once", /^You allowed this once · \d\d:\d\d(.*)$/],
		[
			"Allow for this session",
			/^You allowed this for the session · \d\d:\d\d(.*)$/,
		],
		["Deny and stop", /^You denied this · \d\d:\d\d(.*)$/],
	] as const)
		for (const by of ["a press", "Enter", "Space"])
			test(`${name}, by ${by}`, async ({ page }) => {
				await openShell(page, WIDE);
				await live(page);
				if (by === "a press")
					await page.mouse.click(...(await middle(answer(page, name))));
				else {
					await answer(page, name).focus();
					await page.keyboard.press(by);
				}
				// One answer, one record, and it names what was asked for.
				await expect(records(page)).toHaveText([words]);
				expect(words.exec((await records(page).textContent()) ?? "")?.[1]).toBe(
					"pip install umap-learn==0.5.7",
				);
			});

	test("Deny gives the reason that was typed, by the button as by Enter", async ({
		page,
	}) => {
		for (const by of ["button", "Enter"]) {
			await openShell(page, WIDE);
			await live(page);
			await answer(page, "Deny…").click();
			await page.keyboard.type("no network today");
			if (by === "Enter") await page.keyboard.press("Enter");
			else {
				await live(page);
				await card(page)
					.getByRole("button", { name: "Deny", exact: true })
					.click();
			}
			await expect(records(page)).toHaveText(/^You denied this · \d\d:\d\d/);
			await expect(await opened(records(page))).toContainText(
				"Your reasonno network today",
			);
		}
	});

	test("the Enter that ends an input method's composition denies nothing", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").click();
		await page.keyboard.type("nicht heute");
		const why = card(page).getByLabel("Why", { exact: true });
		for (const how of [{ isComposing: true }, { keyCode: 229 }])
			await why.evaluate((el, how) => {
				el.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Enter",
						bubbles: true,
						cancelable: true,
						...how,
					}),
				);
			}, how);
		await expect(records(page)).toHaveCount(0);
		await expect(why).toHaveValue("nicht heute");
	});

	test("Enter and Space on the heading, and Escape on an answer, give no answer", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await heading(page).focus();
		await page.keyboard.press("Enter");
		await page.keyboard.press("Space");
		for (const name of ANSWERS) {
			await answer(page, name).focus();
			await page.keyboard.press("Escape");
		}
		await page.waitForTimeout(100);
		await expect(records(page)).toHaveCount(0);
		await expect(answer(page, "Deny…")).toBeVisible();
		await expect(slot(page, "live-line")).toHaveCount(0);
	});

	test("a command that is asked again waits like every other", async ({
		page,
	}) => {
		await page.clock.install();
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").click();
		await page.keyboard.type("no");
		await hold(page);
		await page.keyboard.press("Enter");
		await expect(heading(page)).toContainText("Asked again: ");
		// The command has been in view by then: only the second holds the answer back.
		await page.clock.runFor(400);
		await page.mouse.click(...(await middle(answer(page, "Allow once"))));
		await page.clock.runFor(100);
		await expect(records(page)).toHaveCount(1);
		await expect(under(page)).not.toContainText("Not allowed yet");
		await waits(page);
		// The press that came too early does not shorten the second.
		const rest = await waited(page);
		expect(rest).toBeGreaterThan(400);
		expect(rest).toBeLessThan(700);
	});

	test("what is hidden in the reason of an earlier refusal is drawn there too", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").click();
		await card(page)
			.getByLabel("Why", { exact: true })
			.fill("not\u00a0now\u202e");
		await page.keyboard.press("Enter");
		await expect(card(page)).toContainText(
			/You denied this at .*: not.nowU\+202E/,
		);
	});

	test("a denial that Enter sends three times is one", async ({ page }) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").click();
		await page.keyboard.type("no");
		// Three presses in one moment of the page: no render lies between them.
		await card(page)
			.getByLabel("Why", { exact: true })
			.evaluate((el) => {
				for (const type of Array(3).fill(["keydown", "keyup"]).flat())
					el.dispatchEvent(
						new KeyboardEvent(type, {
							key: "Enter",
							bubbles: true,
							cancelable: true,
						}),
					);
			});
		await expect(records(page)).toHaveText([/^You denied this/]);
	});

	test("one request has one answer, also while the host has not taken the card away yet", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		// Three presses in one moment of the page: no render lies between them.
		await card(page).evaluate((el) => {
			for (const name of ["once", "once", "stop"])
				el.querySelector<HTMLElement>(`[data-answer=${name}]`)?.click();
		});
		await expect(records(page)).toHaveText([/^You allowed this once/]);
		await expect(slot(page, "live-line")).toHaveCount(0);
	});

	test("what the card says is there to be seen", async ({ page }) => {
		await openShell(page, WIDE);
		for (const text of [
			"Codex asks to run a command",
			"pip install umap-learn==0.5.7",
			"Needs",
			"to run without this session's limits.",
			AGENT_SAYS,
			"UMAP is not installed.",
			// In the form that has room: with wider letters it is a shorter one, which says the same.
			/exactly this command, (each time )?without limits, (even if (a script that it runs has changed|its script changes), )?until .*revoke it( in Permissions)?\.$/,
		]) {
			// What an answer covers is told to whoever is at it.
			await answer(page, "Allow for this session").focus();
			const at = card(page)
				.locator(":not([hidden])")
				.getByText(text, { exact: false })
				.and(page.locator(":not([hidden])"))
				.first();
			await expect(at, String(text)).toBeInViewport({ ratio: 1 });
			await expect(at, String(text)).toBeVisible();
			// And nothing makes it faint or covers it.
			expect(
				await at.evaluate((el) => {
					let opacity = 1;
					for (let up: Element | null = el; up; up = up.parentElement)
						opacity *= Number(getComputedStyle(up).opacity);
					const b = el.getBoundingClientRect();
					const on = document.elementFromPoint(
						b.left + Math.min(12, b.width / 2),
						b.top + b.height / 2,
					);
					return opacity === 1 && !!on && (el.contains(on) || on.contains(el));
				}),
				String(text),
			).toBe(true);
		}
	});

	test("the summary counts what was denied", async ({ page }) => {
		test.setTimeout(45_000);
		await openShell(page, WIDE);
		for (let i = 0; i < 2; i++) {
			await live(page);
			await goAndPress(answer(page, "Deny…"));
			await page.keyboard.type("no");
			await page.keyboard.press("Enter");
			await expect(records(page)).toHaveCount(i + 1);
		}
		await expect(summary(page)).toContainText("2 denied", { timeout: 10_000 });
	});
});

test.describe("a request and what else is in the panel", () => {
	const peek = (page: Page) => page.locator("[data-slot=peek-card]");
	const viewChip = (page: Page) => slot(page, "view-chip-main");
	const apart = (
		a: { x: number; y: number; width: number; height: number },
		b: { x: number; y: number; width: number; height: number },
	) =>
		a.x + a.width <= b.x ||
		b.x + b.width <= a.x ||
		a.y + a.height <= b.y ||
		b.y + b.height <= a.y;

	test("the way to another request keeps focus, so that the next press goes on", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, requests: 2 });
		const to = (name: string) => card(page).getByRole("button", { name });
		await to("Next request").focus();
		await page.keyboard.press("Enter");
		await expect(card(page)).toContainText("Request 2 of 2");
		await expect(to("Next request")).toBeFocused();
		await to("Previous request").focus();
		await page.keyboard.press("Enter");
		await expect(card(page)).toContainText("Request 1 of 2");
		await expect(to("Previous request")).toBeFocused();
		// A card that comes for another reason has it on its heading, or takes none.
		await live(page);
		await answer(page, "Allow once").click();
		await expect(heading(page)).toBeFocused();
	});

	test("nobody comes back to an answer: after the panel was away, and after the palette, focus is on the heading", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		for (const key of [`${MOD}+Shift+A`, `${MOD}+K`]) {
			await answer(page, "Allow once").focus();
			await page.keyboard.press(key);
			await expect(page.locator("[data-answer]:focus")).toHaveCount(0);
			await page.keyboard.press(key);
			await expect(heading(page)).toBeFocused();
			await live(page);
			await page.keyboard.press("Enter");
			await expect(records(page)).toHaveCount(0);
		}
	});

	test("while it waits a chip opens its preview on a press and on focus, and not for a pointer that rests on it", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		const chip = slot(page, "ref-chip-main").last();
		for (const at of [viewChip(page), chip]) {
			await page.mouse.move(600, 400);
			const [x, y] = await middle(at);
			await page.mouse.move(x, y, { steps: 4 });
			await page.waitForTimeout(600);
			await expect(peek(page)).toHaveCount(0);
			await page.mouse.down();
			await page.mouse.up();
			await expect(peek(page)).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(peek(page)).toHaveCount(0);
		}
		await messageField(page).focus();
		for (let i = 0; i < 9 && (await peek(page).count()) === 0; i++) {
			await page.keyboard.press("Shift+Tab");
			await page.waitForTimeout(250);
		}
		await expect(peek(page)).toBeVisible();
		await expect(chip).toBeFocused();
		// With nothing waiting the pointer is enough.
		await openShell(page, { ...WIDE, agent: "finished" });
		const [x, y] = await middle(viewChip(page));
		await page.mouse.move(x - 30, y - 60);
		await page.mouse.move(x, y, { steps: 4 });
		await expect(peek(page)).toBeVisible();
	});

	for (const [width, height] of [
		[1360, 860],
		[960, 640],
		[640, 480],
		[720, 450],
	])
		test(`a preview lies on none of its answers at ${width} × ${height}`, async ({
			page,
		}) => {
			const show = await openLow(page, { width, height });
			if (width < 868) await show.click();
			// In a low panel the chips show while the composer has focus.
			await messageField(page).focus();
			await viewChip(page).click();
			await expect(peek(page)).toBeVisible();
			await drawn(page);
			const lies = await boxOf(peek(page));
			expect(lies.x).toBeGreaterThanOrEqual(0);
			expect(lies.y).toBeGreaterThanOrEqual(0);
			expect(lies.x + lies.width).toBeLessThanOrEqual(width);
			expect(lies.y + lies.height).toBeLessThanOrEqual(height);
			for (const name of ANSWERS)
				expect(apart(lies, await boxOf(answer(page, name))), name).toBe(true);
			// Beside the panel there is room for all of it.
			if (width >= 868) expect(apart(lies, await boxOf(card(page)))).toBe(true);
		});

	test("one that is open closes when a request arrives", async ({ page }) => {
		await openShell(page, { ...WIDE, agent: "idle" });
		await messageField(page).fill("How many?");
		await page.keyboard.press("Enter");
		await viewChip(page).click();
		await expect(peek(page)).toBeVisible();
		await expect(card(page)).toBeVisible({ timeout: 10_000 });
		await expect(peek(page)).toHaveCount(0);
	});

	test("under forced colours the card that is written in has an edge of its own", async ({
		page,
	}) => {
		await page.emulateMedia({ forcedColors: "active" });
		await openShell(page, WIDE);
		await messageField(page).focus();
		await expect(slot(page, "composer")).toHaveCSS("outline-style", "solid");
		await expect(slot(page, "composer")).toHaveCSS("outline-width", "2px");
	});
});
