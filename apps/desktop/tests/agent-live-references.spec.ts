import { expect, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";
import {
	asked,
	composer,
	does,
	field,
	held,
	open,
	panel,
	say,
	turns,
} from "./live-panel";
import { openShell, routeModule } from "./shell-page";

// What a message refers to, in a session that a service has: it goes along, the record keeps it, and it comes back with the words
// (docs/design/workspace-interaction.md, section 2, "@", and "A message that comes back"). The names are those of
// src/workspace/dev/names.ts.
test.use({ baseURL: DEV });

const PROJECT = "isd://3f2a9c1e-7b64-4d08-9e15-c2a7d5f0b816";
const marks = (page: Page) =>
	panel(page).locator('[data-slot="mention"]').filter({ visible: true });
const chips = (page: Page) => page.locator('[data-slot="ref-chip"]');
/** Writes it, and waits until so many whole names in it are references. */
const write = async (page: Page, text: string, refers: number) => {
	await field(page).pressSequentially(text);
	await expect(marks(page)).toHaveCount(refers);
};
/** Nothing is found any more from `mute` on, until it is let go: what is asked for waits. */
const canMute = async (page: Page) => {
	await routeModule(page, "workspace/dev/names.ts", async (route) => {
		const response = await route.fetch();
		const own = await response.text();
		const as = "export async function lookFor(";
		expect(own).toContain(as);
		await route.fulfill({
			response,
			body: `${own.replace(as, "async function theirs(")}
				let waiting = [];
				window.mute = (isMute, fails) => {
					window.isMute = isMute;
					for (const go of waiting.splice(0)) go(fails);
				};
				export async function lookFor(typed) {
					if (window.isMute && await new Promise((go) => waiting.push(go))) throw new Error("nothing answers");
					return theirs(typed);
				}`,
		});
	});
	return (isMute: boolean, fails = false) =>
		page.evaluate(
			([isMute, fails]) =>
				(
					window as unknown as {
						mute: (isMute: boolean, fails: boolean) => void;
					}
				).mute(isMute, fails),
			[isMute, fails],
		);
};
/** What the messages took along, by what each stands for. */
const took = async (page: Page) =>
	(await asked(page))
		.filter(({ route }) => route === "sendMessage")
		.map(({ rest: [body] }) => {
			const {
				message_id,
				text,
				attachments = [],
			} = body as {
				message_id: string;
				text: string;
				attachments?: { ref: { uri: string }; span: [number, number] }[];
			};
			const bytes = Buffer.from(text, "utf8");
			return {
				message_id,
				refers: attachments.map(({ ref, span }) => [
					ref.uri.slice(PROJECT.length + 1),
					bytes.subarray(...span).toString("utf8"),
				]),
			};
		});

test("what a message refers to goes with it, and stands in it afterwards", async ({
	page,
}) => {
	const mute = await canMute(page);
	await open(page, "steer", "ready");
	await write(page, "看 @fig", 0);
	await page.getByRole("option", { name: "Figure-2" }).click();
	await write(page, "and @RNA-012:35-52?", 2);
	await field(page).press("Enter");
	await expect(field(page)).toHaveText("");
	await expect(chips(page)).toHaveText(["Figure-2", "RNA-012:35–52"]);
	expect((await took(page)).map(({ refers }) => refers)).toEqual([
		[
			["artifact/2", "@Figure-2"],
			["dataset/1/record/RNA-012/region/35-52", "@RNA-012:35-52"],
		],
	]);
	// A press shows what it is, for as long as it leads nowhere.
	await expect(turns(page)).toContainText("You wrote:");
	await chips(page).last().click();
	await expect(page.locator("[data-slot=peek-card-body]")).toHaveText(
		/^RNA-012:35–52riboswitch-set · 18 nt[ACGU]{18}$/,
	);
	await page.keyboard.press("Escape");
	// The next one begins with nothing: where nothing is found, words are words.
	await mute(true);
	await field(page).fill("Is @Figure-2 right?");
	await expect(field(page)).toHaveText("Is @Figure-2 right?");
	await page.waitForTimeout(400);
	await expect(marks(page)).toHaveCount(0);
	await field(page).press("ControlOrMeta+Enter");
	await expect(turns(page).last()).toContainText("You wrote: Is @Figure-2");
	await expect(chips(page)).toHaveCount(2);
	expect((await took(page)).at(-1)?.refers).toEqual([]);
});

test("what has no more to say than its name is no button", async ({ page }) => {
	await open(page, "steer", "ready");
	await write(page, "Is “@Experiment-004” like (@Figure-2)?", 2);
	await field(page).press("Enter");
	await expect(turns(page)).toContainText("You wrote:");
	const [experiment, figure] = [chips(page).first(), chips(page).last()];
	await expect(figure.locator("xpath=ancestor::div[1]")).toHaveText(
		"Is “Experiment-004” like (Figure-2)?",
	);
	await expect(experiment).toHaveText("Experiment-004");
	await experiment.hover();
	await page.waitForTimeout(500);
	await expect(page.locator("[data-slot=peek-card]")).toHaveCount(0);
	await figure.hover();
	await expect(page.locator("[data-slot=peek-card-body]")).toHaveText(
		"Figure-2figures/Figure-2.svg",
	);
	await expect(figure).toHaveRole("button");
	await expect(experiment).not.toHaveRole("button");
	// A line does not end between a chip and the signs around it.
	for (let width = 90; width < 260; width += 2)
		expect(
			await experiment.evaluate((el, width) => {
				const words = el.closest("article") as HTMLElement;
				words.style.width = `${width}px`;
				const beside = el.parentElement as HTMLElement;
				const it = el.getBoundingClientRect();
				return [beside.firstChild, beside.lastChild].map((sign) => {
					const range = document.createRange();
					range.selectNode(sign as Node);
					const { top, bottom } = range.getBoundingClientRect();
					return bottom > it.top && top < it.bottom;
				});
			}, width),
			`at ${width} px`,
		).toEqual([true, true]);
});

test("a long name in a message keeps both of its ends, and its card has all of it", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	await write(page, "Is @NZ", 0);
	await page.getByRole("option").first().click();
	await expect(marks(page)).toHaveCount(1);
	const name = (await marks(page).textContent())?.slice(1) ?? "";
	expect(name.length).toBeGreaterThan(36);
	await field(page).press("Enter");
	await expect(turns(page)).toContainText("You wrote:");
	await expect(chips(page)).toHaveText(
		`${name.slice(0, 20)}…${name.slice(-14)}`,
	);
	await chips(page).click();
	await expect(page.locator("[data-slot=peek-title]")).toHaveText(name);
});

test("a sign between two links stands there once", async ({ page }) => {
	await open(page, "steer", "ready");
	await say(
		page,
		'[A](https://rfam.org/a)"[B](https://rfam.org/b), "[C](https://rfam.org/c)".',
	);
	await expect(turns(page)).toContainText('You wrote: A"B, "C".');
});

test("Attach opens the list, where nothing else can go along", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	const attach = panel(page).getByRole("button", {
		name: "Attach",
		exact: true,
	});
	await attach.hover();
	await expect(page.getByRole("tooltip")).toContainText("From the project");
	await field(page).fill("Is this");
	await attach.click();
	await expect(page.getByRole("option")).toHaveCount(6);
	await expect(field(page)).toBeFocused();
	await expect(field(page)).toHaveValue("Is this @");
	await field(page).press("Enter");
	await expect(field(page)).toHaveValue("Is this @Figure-2 ");
	// From the keyboard too.
	await attach.focus();
	await page.keyboard.press("Enter");
	await expect(page.getByRole("option")).toHaveCount(6);
	await page.keyboard.press("Escape");
	await expect(field(page)).toHaveValue("Is this @Figure-2 ");
	// An answer to a question takes nothing along.
	await field(page).fill("Ask which colour");
	await field(page).press("Enter");
	await expect(attach).toHaveAttribute("aria-disabled", "true");
	await page.mouse.move(0, 0);
	await attach.hover();
	await expect(page.getByRole("tooltip")).toHaveText(
		"An answer is words alone",
	);
	await attach.click({ force: true });
	await page.waitForTimeout(200);
	await expect(page.getByRole("option")).toHaveCount(0);
	await expect(field(page)).toHaveValue("");
});

test("the button that opened the list closes it, and leaves nothing behind", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	const attach = panel(page).getByRole("button", {
		name: "Attach",
		exact: true,
	});
	const options = page.getByRole("option");
	await field(page).fill("Is");
	const ground = () =>
		attach.evaluate((el) => getComputedStyle(el).backgroundColor);
	await page.mouse.move(0, 0);
	const before = await ground();
	for (let n = 0; n < 2; n++) {
		await attach.click();
		await expect(options).toHaveCount(6);
		await expect(field(page)).toHaveValue("Is @");
		await page.mouse.move(0, 0);
		expect(await ground()).not.toBe(before);
		await attach.click();
		await expect(options).toHaveCount(0);
		await expect(field(page)).toHaveValue("Is");
		await expect(field(page)).toBeFocused();
		await page.mouse.move(0, 0);
		await expect.poll(ground).toBe(before);
	}
	// What the person has written themselves stays.
	await field(page).pressSequentially(" @fi");
	await expect(options).toHaveCount(2);
	await attach.click();
	await expect(options).toHaveCount(0);
	await expect(field(page)).toHaveValue("Is @fi");
});

test("a second press on + takes the sign away also while Studio still looks", async ({
	page,
}) => {
	await open(page, "steer", "slow");
	await field(page).fill("Is");
	const attach = composer(page).getByRole("button", { name: "Attach" });
	await attach.click();
	await expect(field(page)).toHaveValue("Is @");
	await attach.click();
	await expect(field(page)).toHaveValue("Is");
	await page.waitForTimeout(1300);
	await expect(page.getByRole("option")).toHaveCount(0);
	await expect(field(page)).toHaveValue("Is");
});

test("letters after + are a name in a small window too, and never other limits", async ({
	page,
}) => {
	await openShell(page, {
		width: 640,
		height: 512,
		service: "steer",
		refers: "ready",
	});
	await page
		.getByRole("group", { name: "Canvas or agent" })
		.getByRole("button", { name: /^Agent/ })
		.click();
	const limits = panel(page).getByRole("button", { name: /^Limits: / });
	await expect(limits).toHaveAccessibleName("Limits: Ask first");
	const plus = panel(page).getByRole("button", {
		name: "Attach, model and limits",
	});
	const menu = page.getByRole("menu");
	for (const typed of ["work", "rib", "@fi"]) {
		await plus.click();
		await expect(menu).toBeVisible();
		await page.keyboard.type(typed);
		await expect(menu).toHaveCount(0);
		await expect(field(page)).toBeFocused();
		await expect(field(page)).toHaveValue(`@${typed.replace("@", "")}`);
		if (typed === "@fi") await expect(page.getByRole("option")).toHaveCount(2);
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.press("Backspace");
	}
	await expect(limits).toHaveAccessibleName("Limits: Ask first");
	// All of the menu is in sight, and its keys are what they were.
	await plus.click();
	const first = menu.getByRole("menuitem", { name: /^From the project…/ });
	await expect(first).toBeInViewport({ ratio: 1 });
	await expect(menu.getByText("Attach", { exact: true })).toHaveCount(0);
	expect(
		await menu.evaluate((el) => el.scrollHeight - el.clientHeight),
	).toBeLessThanOrEqual(1);
	await page.keyboard.press("ArrowDown");
	await expect(menu).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(plus).toBeFocused();
	await expect(field(page)).toHaveValue("");
	// While the agent asks, nothing goes along: there the letters lead where they do in any menu.
	await field(page).fill(`Choose ${"one of many long words ".repeat(20)}`);
	await field(page).press("Enter");
	await expect(panel(page)).toContainText("Codex asks a question");
	// The panel has its form by then, in which this button has the limits as well.
	await page.waitForTimeout(500);
	await plus.click();
	await expect(menu).toBeVisible();
	await page.keyboard.type("r");
	await expect(
		menu.getByRole("menuitemradio", { name: /^Read only/ }),
	).toBeFocused();
	await page.keyboard.press("Escape");
	await expect(field(page)).toHaveValue("");
});

for (const [state, says, more] of [
	["gone", "Figure-2 (that version not kept)", "This version was not kept."],
	[
		"missing",
		"Figure-2 (file not found)",
		"It may have been moved or renamed outside Studio.",
	],
	[
		"unresolved",
		"Figure-2 (not found in this project)",
		"It is not in this project any more.",
	],
] as const)
	test(`a message says what became of what it refers to: ${state}`, async ({
		page,
	}) => {
		await routeModule(page, "workspace/dev/names.ts", async (route) => {
			const response = await route.fetch();
			const as = "export async function lookUp(";
			const own = await response.text();
			expect(own).toContain(as);
			await route.fulfill({
				response,
				body: `${own.replace(as, "async function theirs(")}
					export const lookUp = async (address) => ({
						...(await theirs(address)),
						...(address.endsWith("/artifact/2") && { state: "${state}" }),
					});`,
			});
		});
		await open(page, "steer", "ready");
		await write(page, "Is @Figure-2 or @Figure-1 right?", 2);
		await field(page).press("Enter");
		await expect(chips(page)).toHaveText([says, "Figure-1"]);
		// What still comes in scrolls, and that closes a peek.
		await expect(turns(page)).toContainText("You wrote: Is @Figure-2");
		await chips(page).first().click();
		await expect(page.locator("[data-slot=peek-card-body]")).toContainText(
			more,
		);
	});

test("what Studio knows of a thing is said at once where it is named again", async ({
	page,
}) => {
	await routeModule(page, "workspace/dev/names.ts", async (route) => {
		const response = await route.fetch();
		const as = "export async function lookUp(";
		const own = await response.text();
		expect(own).toContain(as);
		// It is told once, and after that no answer comes.
		await route.fulfill({
			response,
			body: `${own.replace(as, "async function theirs(")}
				let asked = 0;
				export async function lookUp(address) {
					if (asked++ > 0) await new Promise(() => {});
					return { ...(await theirs(address)), state: "stale" };
				}`,
		});
	});
	await open(page, "steer", "ready");
	for (const n of [1, 2]) {
		await write(page, "Is @Figure-2 right?", 1);
		await field(page).press("Enter");
		await expect(chips(page)).toHaveCount(n);
		await expect(chips(page).last()).toHaveText("Figure-2 (older version)");
	}
});

for (const how of ["edits", "takes back"] as const)
	test(`whoever ${how} a held message has what it refers to`, async ({
		page,
	}) => {
		await open(page, "none", "ready");
		await say(page, "Work");
		await expect(turns(page)).toHaveCount(1);
		await write(page, "Is @Figure-2 right?", 1);
		await field(page).press("Enter");
		await expect(held(page).locator('[data-slot="ref-chip"]')).toHaveText([
			"Figure-2",
		]);
		// Another one joins it, and what it refers to stands further on.
		await write(page, "Or @Experiment-004?", 1);
		await field(page).press("Enter");
		await expect(held(page).locator('[data-slot="ref-chip"]')).toHaveText([
			"Figure-2",
			"Experiment-004",
		]);
		await held(page)
			.getByRole("button", { name: how === "edits" ? "Edit" : "Withdraw" })
			.click();
		const text = "Is @Figure-2 right?\n\nOr @Experiment-004?";
		if (how === "edits") {
			await expect(field(page)).toHaveValue(text);
			await expect(marks(page)).toHaveText(["@Figure-2", "@Experiment-004"]);
			await field(page).press("Enter");
		} else {
			await expect(held(page)).toHaveCount(0);
			// While the agent works it waits there again at once.
			await panel(page).getByRole("button", { name: "Put back" }).click();
		}
		await expect(field(page)).toHaveValue("");
		await expect(held(page).locator('[data-slot="ref-chip"]')).toHaveText([
			"Figure-2",
			"Experiment-004",
		]);
		expect((await took(page)).at(-1)?.refers).toEqual([
			["artifact/2", "@Figure-2"],
			["experiment/4", "@Experiment-004"],
		]);
	});

test("a message that did not go comes back with what it refers to", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	await does(page, (service) =>
		service.breaks("sendMessage", {
			status: 409,
			code: null,
			detail: "Figure-2 is not in this project any more.",
			record: null,
		}),
	);
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText(
		"Not sent: Figure-2 is not in this project any more.",
	);
	await expect(field(page)).toHaveText("Is @Figure-2 right?");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
	await field(page).press("Enter");
	await expect(chips(page)).toHaveText(["Figure-2"]);
	const [first, second] = await took(page);
	expect(second.refers).toEqual(first.refers);
	expect(second.refers).toHaveLength(1);
});

/** What there is by this name now: the service names the version that it has as somebody looks. */
const versions = async (page: Page) => {
	await routeModule(page, "workspace/dev/names.ts", async (route) => {
		const response = await route.fetch();
		const as = "export async function lookFor(";
		const own = await response.text();
		expect(own).toContain(as);
		await route.fulfill({
			response,
			body: `${own.replace(as, "async function theirs(")}
				export const lookFor = async (typed) => {
					const { found, more } = await theirs(typed);
					const at = "?v=sha256:" + (window.isChanged ? "b" : "a").repeat(64);
					return { found: found.map((one) => ({ ...one, id: one.id + at })), more };
				};`,
		});
	});
	return () => page.evaluate(() => Object.assign(window, { isChanged: true }));
};
/** The version that each reference of the last message names. */
const versionsIn = async (page: Page) =>
	(await took(page)).at(-1)?.refers.map(([to]) => to.slice(-1));

test("what was written since refers to what is there now, and not to what an older message did", async ({
	page,
}) => {
	const changes = await versions(page);
	await open(page, "none", "ready");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).press("Enter");
	await expect(held(page)).toHaveCount(1);
	expect(await versionsIn(page)).toEqual(["a"]);
	await changes();
	await write(page, "And @Figure-2 now?", 1);
	await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
	await expect(field(page)).toHaveValue(
		"Is @Figure-2 right?\nAnd @Figure-2 now?",
	);
	await expect(marks(page)).toHaveCount(2);
	await field(page).focus();
	await field(page).evaluate((el: HTMLTextAreaElement) =>
		el.setSelectionRange(0, el.value.indexOf("And")),
	);
	await page.keyboard.press("Backspace");
	await expect(field(page)).toHaveValue("And @Figure-2 now?");
	await field(page).press("Enter");
	await expect(turns(page)).toHaveCount(2);
	expect(await versionsIn(page)).toEqual(["b"]);
});

test("a message that comes back by itself has what it refers to, and so has one withdrawn beside another", async ({
	page,
}) => {
	await open(page, "none", "ready");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).press("Enter");
	await expect(held(page)).toHaveCount(1);
	await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
	await expect(field(page)).toHaveValue("Is @Figure-2 right?");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
	// Held again while the next turn runs, and written beside.
	await field(page).fill("");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(2);
	await write(page, "Is @Figure-1 right?", 1);
	await field(page).press("Enter");
	await expect(held(page)).toHaveCount(1);
	await write(page, "Or this?", 0);
	await held(page).getByRole("button", { name: "Withdraw" }).click();
	await expect(held(page)).toHaveCount(0);
	await expect(field(page)).toHaveValue("Or this?");
	await field(page).fill("");
	await panel(page).getByRole("button", { name: "Put back" }).click();
	await expect(chips(page)).toHaveText(["Figure-1"]);
	expect((await took(page)).at(-1)?.refers).toEqual([
		["artifact/1", "@Figure-1"],
	]);
});

test("a message that joins the turn that runs has what it refers to", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).press("Enter");
	await expect(chips(page)).toHaveText(["Figure-2"]);
	await expect(turns(page)).toHaveCount(1);
});

test("a message taken back has all that it refers to, also what this window has not been told of", async ({
	page,
}) => {
	await open(page, "none", "ready");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).press("Enter");
	await expect(held(page)).toHaveCount(1);
	await does(page, (service) => service.tells(false));
	await write(page, "Or @Experiment-004?", 1);
	await field(page).press("Enter");
	await expect.poll(async () => (await took(page)).length).toBe(3);
	await expect(field(page)).toHaveValue("");
	await held(page).getByRole("button", { name: "Edit" }).click();
	await expect(field(page)).toHaveValue(/Or @Experiment-004\?$/);
	await expect(marks(page)).toHaveText(["@Figure-2", "@Experiment-004"]);
});

test("an answer takes the references of its box along: what is pasted later is words", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	// An answer is words alone, and so it can have as many of them as it likes.
	const text = `Is ${"@Figure-2 ".repeat(33)}right?`;
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).fill(text);
	await expect(marks(page)).toHaveCount(33);
	await does(page, (service) => {
		void service.routes.sendMessage(service.id, {
			message_id: "elsewhere",
			text: "Ask which figure",
		});
	});
	await expect(panel(page)).toContainText("Which figure?");
	// What was written before is an answer only once that is said.
	await page.waitForTimeout(1100);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText("Send again to answer it");
	await page.waitForTimeout(1100);
	await field(page).press("Enter");
	await expect(field(page)).toHaveValue("");
	await expect(turns(page).last()).toContainText("@Figure-2 right?");
	await field(page).fill("So @Figure-2 it is");
	await page.waitForTimeout(200);
	await expect(marks(page)).toHaveCount(0);
});

test("words that nobody could check come back without what they refer to", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	await say(page, "Hello");
	await expect(turns(page)).toHaveCount(1);
	await does(page, (service) => {
		service.tells(false);
		service.findsUnchecked("Is @Figure-2 right?");
		Object.assign(service.events.at(-1)?.data ?? {}, {
			attachments: [
				{
					type: "reference",
					ref: {
						uri: "isd://aaaaaaaa-7b64-4d08-9e15-c2a7d5f0b816/dataset/9",
						label: "Figure-2",
					},
					span: [3, 12],
				},
			],
		});
		service.tells(true);
	});
	await panel(page)
		.getByRole("button", { name: "Put in the message box" })
		.click();
	await expect(field(page)).toHaveValue("Is @Figure-2 right?");
	await page.waitForTimeout(200);
	await expect(marks(page)).toHaveCount(0);
	await expect(chips(page)).toHaveCount(0);
	await field(page).press("Enter");
	await expect(field(page)).toHaveValue("");
	expect((await took(page)).at(-1)?.refers).toEqual([]);
});

test("more than a message can take along is said before it is sent", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).fill(`${"@Figure-2 ".repeat(32)}and @Figure-2?`);
	await expect(marks(page)).toHaveCount(33);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText(
		"A message can refer to 32 things at most, and this one refers to 33.",
	);
	expect(await took(page)).toEqual([]);
	await field(page).fill("@Figure-2 ".repeat(32));
	await expect(marks(page)).toHaveCount(32);
	await field(page).press("Enter");
	await expect(field(page)).toHaveValue("");
	expect((await took(page)).at(-1)?.refers).toHaveLength(32);
});

test("two that were held together and refer to more than one message can are put back into the box", async ({
	page,
}) => {
	await open(page, "none", "ready");
	await say(page, "Work");
	for (let n = 0; n < 2; n++) {
		await write(page, "Is @Figure-2 right?", 1);
		await field(page).fill("@Figure-2 ".repeat(20));
		await expect(marks(page)).toHaveCount(20);
		await field(page).press("Enter");
		await expect(field(page)).toHaveValue("");
	}
	await expect(chips(page)).toHaveCount(40);
	const before = (await took(page)).length;
	await held(page).getByRole("button", { name: "Withdraw" }).click();
	await expect(held(page)).toHaveCount(0);
	await panel(page).getByRole("button", { name: "Put back" }).click();
	await expect(marks(page)).toHaveCount(40);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText(
		"A message can refer to 32 things at most, and this one refers to 40.",
	);
	expect(await took(page)).toHaveLength(before);
});

test("told that the words went before, the box keeps the same words that refer to something else", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	await does(page, (service) => {
		service.tells(false);
		for (let n = 0; n < 3; n++) service.breaks("sendMessage", undefined, true);
	});
	await field(page).fill("Is @Figure-2 right?");
	await field(page).press("Enter");
	await expect(composer(page)).toContainText("the agent gets it once");
	await field(page).press("End");
	for (let n = 0; n < 7; n++) await field(page).press("ArrowLeft");
	await field(page).press("Backspace");
	await field(page).pressSequentially("2");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
	await does(page, (service) => service.tells(true));
	await expect(turns(page)).toHaveCount(1);
	await page.waitForTimeout(300);
	await expect(field(page)).toHaveValue("Is @Figure-2 right?");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
});

test("told at once that the words went before and that others came back, the box keeps the others", async ({
	page,
}) => {
	await open(page, "none", "ready");
	await does(page, (service) => {
		service.tells(false);
		for (let n = 0; n < 3; n++) service.breaks("sendMessage", undefined, true);
	});
	await say(page, "Work on it");
	await expect(composer(page)).toContainText("the agent gets it once");
	// Another window's message is held, and the turn is stopped, before this window hears of anything.
	await does(page, async (service) => {
		await service.routes.sendMessage(service.id, {
			message_id: "elsewhere",
			text: "And the other one",
		});
		await service.routes.interruptSession(service.id);
		service.tells(true);
	});
	await expect(field(page)).toHaveValue(/^And the other one/);
	await page.waitForTimeout(300);
	await expect(field(page)).toHaveValue(/^And the other one/);
});

test("two that come back at once both have what they refer to", async ({
	page,
}) => {
	await open(page, "none", "ready");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	// Another window's messages are held, and each turn is stopped, before this window hears of anything.
	await does(page, async (service) => {
		service.tells(false);
		const { sendMessage, interruptSession } = service.routes;
		const sends = (message_id: string, text: string, path: string) => {
			const [label] = /(?<=@)\S+/.exec(text) ?? [""];
			const at = text.indexOf("@");
			return sendMessage(service.id, {
				message_id,
				text,
				attachments: [
					{
						type: "reference",
						ref: {
							uri: `isd://3f2a9c1e-7b64-4d08-9e15-c2a7d5f0b816/${path}`,
							label,
						},
						span: [at, at + label.length + 1],
					},
				],
			});
		};
		await sends("one", "Is @Figure-2 right?", "artifact/2");
		await interruptSession(service.id);
		await sendMessage(service.id, { message_id: "between", text: "Work on" });
		await sends("two", "And @Experiment-004 too?", "experiment/4");
		await interruptSession(service.id);
		service.tells(true);
	});
	await expect(field(page)).toHaveValue(/Experiment-004[\s\S]*Figure-2/);
	await expect(marks(page)).toHaveText(["@Experiment-004", "@Figure-2"]);
	await field(page).press("Enter");
	await expect(field(page)).toHaveValue("");
	expect(
		(await took(page)).at(-1)?.refers.map(([path]: string[]) => path),
	).toEqual(["experiment/4", "artifact/2"]);
});

test("a box that is emptied keeps no names, also when another message is taken back in the same moment", async ({
	page,
}) => {
	const changes = await versions(page);
	await open(page, "none", "ready");
	await does(page, (service) => {
		service.tells(false);
		for (let n = 0; n < 3; n++) service.breaks("sendMessage", undefined, true);
	});
	await write(page, "Work on @Figure-2 now", 1);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText("the agent gets it once");
	await does(page, async (service) => {
		await service.routes.sendMessage(service.id, {
			message_id: "elsewhere",
			text: "And the other one",
		});
		await service.routes.withdrawMessage(service.id, "elsewhere");
		service.tells(true);
	});
	await expect(field(page)).toHaveValue("");
	// It is looked for again, and is what has this name by now.
	await changes();
	await field(page).fill("Then @Figure-2 again");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
	await field(page).press("Enter");
	await expect(field(page)).toHaveValue("");
	expect(await versionsIn(page)).toEqual(["b"]);
});

test("in a message that came back a sign goes when the thing is there, and no reference comes", async ({
	page,
}) => {
	await page.clock.install();
	await open(page, "steer", "ready");
	await does(page, (service) =>
		service.breaks("sendMessage", {
			status: 409,
			code: null,
			detail: "The project is locked.",
			record: null,
		}),
	);
	const sign = panel(page).locator('[data-slot="mention-left"]:visible');
	await write(page, "Is @Figure-3 so?", 0);
	await expect(sign).toHaveText(["@Figure-3"]);
	await field(page).press("ControlOrMeta+Enter");
	await expect(composer(page)).toContainText("The project is locked.");
	await expect(field(page)).toHaveValue("Is @Figure-3 so?");
	await expect(sign).toHaveText(["@Figure-3"]);
	await page.evaluate(() => window.shellDev?.draws("Figure-3"));
	await page.clock.fastForward(11_000);
	await field(page).blur();
	await field(page).focus();
	await expect(sign).toHaveCount(0);
	await page.waitForTimeout(300);
	await expect(marks(page)).toHaveCount(0);
});

for (const [how, fails] of [
	["comes when the message is back", false],
	["never comes", true],
] as const)
	test(`a message comes back as the same one where the answer to its name ${how}`, async ({
		page,
	}) => {
		const mute = await canMute(page);
		await open(page, "steer", "ready");
		await does(page, (service) => {
			service.tells(false);
			for (let n = 0; n < 3; n++)
				service.breaks("sendMessage", undefined, true);
		});
		await mute(true);
		const text = "Is @Figure-2";
		await field(page).pressSequentially(text);
		// By the button the box loses the keyboard meanwhile.
		if (fails) await field(page).press("ControlOrMeta+Enter");
		else await composer(page).locator('[data-slot="send"]').click();
		await expect(composer(page)).toContainText("the agent gets it once");
		await expect(field(page)).toHaveValue(text);
		await mute(false, fails);
		await page.waitForTimeout(600);
		await expect(marks(page)).toHaveCount(0);
		await expect(page.getByRole("listbox")).toHaveCount(0);
		const first = (await took(page)).at(-1);
		expect(first?.refers).toEqual([]);
		const before = (await took(page)).length;
		await field(page).press("ControlOrMeta+Enter");
		await expect
			.poll(async () => (await took(page)).length)
			.toBeGreaterThan(before);
		expect((await took(page)).at(-1)).toEqual(first);
	});

test("a name that was taken away again changes nothing in the message that comes back", async ({
	page,
}) => {
	const changes = await versions(page);
	await open(page, "steer", "ready");
	await does(page, (service) => {
		service.tells(false);
		for (let n = 0; n < 3; n++) service.breaks("sendMessage", undefined, true);
		service.delay = 600;
	});
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).press("Enter");
	await changes();
	await write(page, "Is @Figure-2 so", 1);
	await field(page).fill("");
	await expect(field(page)).toHaveValue("Is @Figure-2 right?");
	await expect(composer(page)).toContainText("the agent gets it once");
	const first = (await took(page))[0];
	expect(first.refers[0][0].slice(-1)).toBe("a");
	const before = (await took(page)).length;
	await field(page).press("Enter");
	await expect
		.poll(async () => (await took(page)).length)
		.toBeGreaterThan(before);
	const last = (await took(page)).at(-1);
	expect(last?.refers).toEqual(first.refers);
	expect(last?.message_id).toBe(first.message_id);
});

test("Retry sends what its turn referred to as another message than the same words in the box", async ({
	page,
}) => {
	const mute = await canMute(page);
	await open(page, "steer", "ready");
	await write(page, "Fail @Figure-2 now", 1);
	await field(page).press("Enter");
	await expect(turns(page)).toContainText("Failed");
	await does(page, (service) => {
		service.tells(false);
		for (let n = 0; n < 3; n++) service.breaks("sendMessage", undefined, true);
	});
	await mute(true);
	await field(page).fill("Fail @Figure-2 now");
	await field(page).press("ControlOrMeta+Enter");
	await expect(composer(page)).toContainText("the agent gets it once");
	const before = await took(page);
	expect(before.at(-1)?.refers).toEqual([]);
	await turns(page).getByRole("button", { name: "Retry" }).click();
	await expect
		.poll(async () => (await took(page)).length)
		.toBeGreaterThan(before.length);
	const last = (await took(page)).at(-1);
	expect(last?.refers).toEqual([["artifact/2", "@Figure-2"]]);
	expect(before.map(({ message_id }) => message_id)).not.toContain(
		last?.message_id,
	);
});

test("stopped while it starts again, a message with a reference is still the same one", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	await does(page, (service) => {
		service.tells(false);
		for (let n = 0; n < 3; n++) service.breaks("sendMessage", undefined, true);
	});
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText("the agent gets it once");
	await does(page, (service) => service.end());
	await field(page).press("Enter");
	await expect(composer(page)).toContainText("may do the work twice");
	const opens = await page.evaluateHandle(() => {
		const routes = window.shellDev?.service?.routes;
		if (!routes) throw new Error("no service");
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
		"you stopped it before Codex had started",
	);
	await opens.evaluate(({ goesOn }) => goesOn());
	const before = await took(page);
	await field(page).press("Enter");
	await expect
		.poll(async () => (await took(page)).length)
		.toBeGreaterThan(before.length);
	expect(
		new Set((await took(page)).map(({ message_id }) => message_id)).size,
	).toBe(1);
});

test("the same words that refer to something else are another message", async ({
	page,
}) => {
	await open(page, "steer", "ready");
	const loses = () => does(page, (service) => service.breaks("sendMessage"));
	// The answer is lost each time.
	for (let n = 0; n < 12; n++) await loses();
	await field(page).fill("Is @Figure-2 right?");
	await field(page).press("Enter");
	await expect(composer(page)).toContainText("the agent gets it once");
	await expect(field(page)).toHaveText("Is @Figure-2 right?");
	const before = await took(page);
	// Sent again as it is, it is the same one.
	await field(page).press("Enter");
	await expect
		.poll(async () => (await took(page)).length)
		.toBeGreaterThan(before.length);
	await expect(field(page)).toHaveText("Is @Figure-2 right?");
	await expect(composer(page)).toContainText("the agent gets it once");
	const again = await took(page);
	expect(again.at(-1)?.message_id).toBe(before[0].message_id);
	// Also after a while: a reference more would make another message of it, and the agent would do the work twice.
	await page.waitForTimeout(600);
	await expect(marks(page)).toHaveCount(0);
	await expect(composer(page)).toContainText("the agent gets it once");
	// Now the name is a reference.
	await field(page).press("End");
	for (let n = 0; n < 7; n++) await field(page).press("ArrowLeft");
	await field(page).press("Backspace");
	await field(page).pressSequentially("2");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
	await expect(composer(page)).toContainText("may do the work twice");
	await field(page).press("End");
	await field(page).press("Enter");
	await expect
		.poll(async () => (await took(page)).at(-1)?.refers.length)
		.toBe(1);
	const other = (await took(page)).at(-1)?.message_id;
	expect(other).not.toBe(before[0].message_id);
	// And that one is the same again where it is sent as it is.
	await expect(field(page)).toHaveText("Is @Figure-2 right?");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
	const sent = (await took(page)).length;
	await field(page).press("Enter");
	await expect
		.poll(async () => (await took(page)).length)
		.toBeGreaterThan(sent);
	expect((await took(page)).at(-1)?.message_id).toBe(other);
});

test("of two that are withdrawn together the one that is not in the box keeps what it refers to", async ({
	page,
}) => {
	await open(page, "none", "ready");
	await say(page, "Work");
	await expect(turns(page)).toHaveCount(1);
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).press("Enter");
	await expect(held(page)).toHaveCount(1);
	// The second one is there, and nobody says so: its words stand in the box as well.
	await does(page, (service) => {
		service.tells(false);
		for (let n = 0; n < 3; n++) service.breaks("sendMessage", undefined, true);
	});
	await write(page, "Or @Experiment-004?", 1);
	await field(page).press("Enter");
	await expect(composer(page)).toContainText("the agent gets it once");
	await field(page).press("End");
	await field(page).press("Shift+Enter");
	await field(page).pressSequentially("And so on");
	await does(page, (service) => service.tells(true));
	await expect(held(page)).toContainText("Or");
	await held(page).getByRole("button", { name: "Withdraw" }).click();
	await expect(held(page)).toHaveCount(0);
	await field(page).fill("");
	await panel(page).getByRole("button", { name: "Put back" }).click();
	await expect(held(page)).toHaveCount(1);
	await expect(held(page)).not.toContainText("Or");
	expect((await took(page)).at(-1)?.refers).toEqual([
		["artifact/2", "@Figure-2"],
	]);
});

test("what a closed session leaves behind goes along into a new one", async ({
	page,
}) => {
	await openShell(page, {
		width: 1280,
		height: 800,
		service: "sessions",
		refers: "ready",
	});
	await page.evaluate(async () => {
		const sessions = window.shellDev?.sessions;
		const one = await sessions?.has("Old", 60_000, ["Hello"]);
		one?.end();
		if (one) one.isGone = true;
	});
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
	await page
		.locator("[data-region=sidebar]")
		.getByRole("button", { name: /^Old/ })
		.click();
	await write(page, "Is @Figure-2 right?", 1);
	await field(page).press("Enter");
	await composer(page)
		.getByRole("button", { name: "Go on in a new session" })
		.click();
	await expect(field(page)).toHaveText("Is @Figure-2 right?");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
	await field(page).press("Enter");
	await expect(chips(page)).toHaveText(["Figure-2"]);
});
