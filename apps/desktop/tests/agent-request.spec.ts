// A request in the agent panel at /?shell (docs/design/workspace-interaction.md, section 4): an answer is never given by accident,
// and never without what it is about having been in view. The timings are those with which a reader got an answer that nobody
// meant to give; the presses are real ones, down and up on their own.
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	DEV,
	layoutKey,
	MOD,
	messageField,
	type OpenOptions,
	openShell,
	region,
	resizeTo,
	settle,
	THEMES,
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
	card(page).getByRole("group", { name: "In the agent's words" });
const under = (page: Page) => slot(page, "under-the-answers");
/** The answers can be given. */
const live = (page: Page) =>
	expect(card(page)).not.toHaveAttribute("data-settling", { timeout: 5000 });
const waits = (page: Page) =>
	expect(card(page)).toHaveAttribute("data-settling");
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
const drawn = (page: Page) =>
	page.evaluate(async () => {
		for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
	});
/** From now: resolves when so many ms have gone by, however long what is between took. */
const clock = () => {
	const start = Date.now();
	return (page: Page, ms: number) =>
		page.waitForTimeout(Math.max(0, start + ms - Date.now()));
};

test.describe("an answer counts from a second after the answers came into view, and by when its press began", () => {
	for (const { width, height } of [
		{ width: 640, height: 480 },
		{ width: 720, height: 450 },
	])
		test(`the press on Show, made twice, answers nothing at ${width} × ${height}`, async ({
			page,
		}) => {
			test.setTimeout(60_000);
			for (const apart of [90, 250, 410]) {
				const show = await openLow(page, { width, height, requests: "long" });
				const [x, y] = await middle(show);
				await page.mouse.click(x, y);
				await page.waitForTimeout(apart);
				await page.mouse.click(x, y);
				await expect(card(page)).toBeVisible();
				// And wherever else on the answers the second one falls.
				for (const name of ANSWERS) {
					await page.mouse.click(...(await middle(answer(page, name))));
					await page.waitForTimeout(apart);
				}
				await expect(records(page), `${apart} ms apart`).toHaveCount(0);
				await expect(under(page)).toBeHidden();
				await expect(
					card(page).getByRole("group", { name: "Deny" }),
				).toHaveCount(0);
			}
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
		await openShell(page, { ...WIDE, requests: 2 });
		await live(page);
		const at = await middle(answer(page, "Allow once"));
		await card(page).getByRole("button", { name: "Next request" }).click();
		await waits(page);
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(0);

		await live(page);
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(card(page)).toBeHidden();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(0);
		await waits(page);

		await live(page);
		await page.evaluate(() => {
			Object.assign(document, { hasFocus: () => false });
			window.dispatchEvent(new Event("blur"));
		});
		// Behind other windows it looks as before. The press that brings it to the front comes with its focus.
		await page.waitForTimeout(300);
		await live(page);
		await page.evaluate(() => {
			Object.assign(document, { hasFocus: () => true });
			window.dispatchEvent(new Event("focus"));
		});
		await page.mouse.click(...at);
		await expect(records(page)).toHaveCount(0);
		await waits(page);
		await live(page);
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
		await expect(card(page).getByLabel("Why (optional)")).toBeFocused();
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
				.map((el) => el.textContent),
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
			for (const requests of [undefined, 2, "long", "hiding"] as const) {
				const show = await openLow(page, { width, height, requests });
				if (width < 868) await show.click();
				await expect(card(page)).toBeVisible();
				expect(await inReach(page), String(requests)).toEqual([...ANSWERS]);
				await expect(slot(page, "composer")).toBeInViewport({ ratio: 1 });
				// Written in, a low composer shows its chips.
				await messageField(page).focus();
				await drawn(page);
				expect(await inReach(page), `${requests}, written in`).toEqual([
					...ANSWERS,
				]);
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

	test("its lines begin where they were asked to begin", async ({ page }) => {
		await openShell(page, { width: 1440, height: 1100, requests: "long" });
		const from = await command(page).evaluate((el) => {
			const range = document.createRange();
			const words = el.firstChild as Text;
			const left = (at: number) => {
				range.setStart(words, at);
				range.setEnd(words, at + 1);
				return range.getBoundingClientRect().left;
			};
			const text = words.data;
			return ["families[row", "with open", "writer = csv"].map(
				(line) => (left(text.indexOf(line)) - left(0)) / (left(1) - left(0)),
			);
		});
		// As many letters in as the agent wrote.
		expect(from.map((letters) => Math.round(letters * 10) / 10)).toEqual([
			4, 4, 8,
		]);
	});

	test("where there is no room the button says how many lines are missing, and goes on to them", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 640, requests: "long" });
		expect(await whole(command(page))).toBe(false);
		await expect(command(page)).toHaveAttribute("tabindex", "0");
		/** What is below the edge, by the lines themselves. */
		const missing = () =>
			command(page).evaluate((el) =>
				Math.ceil(
					(el.scrollHeight - 3 - el.scrollTop - el.clientHeight - 2) / 18,
				),
			);
		const first = await missing();
		expect(first).toBeGreaterThan(2);
		await expect(more(page)).toHaveText(`${first} more lines`);
		await more(page).click();
		await drawn(page);
		await expect(more(page)).toHaveCount(first > 10 ? 1 : 0);
		// The button went with the last line, and focus stays with the text.
		await expect(command(page)).toBeFocused();
		expect(
			await command(page).evaluate(
				(el) => el.scrollHeight - el.clientHeight - el.scrollTop,
			),
		).toBeLessThanOrEqual(2);
	});

	test("nothing is allowed while a line of it has never been in view; that press shows the rest, and denying works", async ({
		page,
	}) => {
		for (const name of ["Allow once", "Allow for this session"] as const) {
			await openShell(page, { width: 960, height: 680, requests: "long" });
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
			for (const line of await command(page).evaluate((el) => {
				const box = el.getBoundingClientRect();
				const text = el.firstChild as Text;
				const lines: string[] = [];
				let at = 0;
				for (const line of text.data.split("\n")) {
					const range = document.createRange();
					range.setStart(text, at);
					range.setEnd(text, at + line.length);
					const b = range.getBoundingClientRect();
					if (b.top >= box.top - 2 && b.bottom <= box.bottom + 2)
						lines.push(line);
					at += line.length + 1;
				}
				return lines;
			}))
				seen.add(line);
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
			/** Measured here and not asked of the card: which lines stand whole in what is not cut off, and how many there are. */
			const look = () =>
				command(page).evaluate((el) => {
					const s = getComputedStyle(el);
					const line = Number.parseFloat(s.lineHeight);
					const [above, under] = [s.paddingTop, s.paddingBottom].map(
						Number.parseFloat,
					);
					const box = el.getBoundingClientRect();
					const around = el
						.closest("[data-slot=request-command]")
						?.parentElement?.getBoundingClientRect();
					const bottom = Math.min(box.bottom, around?.bottom ?? 0);
					const lines = [];
					const count = Math.round((el.scrollHeight - above - under) / line);
					for (let i = 0; i < count; i++) {
						const top = box.top - el.scrollTop + above + i * line;
						if (top >= box.top - 3 && top + line <= bottom + 3) lines.push(i);
					}
					return { lines, count };
				});
			const seen = new Set<number>();
			for (let press = 0; press < 12; press++) {
				await live(page);
				const { lines, count } = await look();
				const before = seen.size;
				for (const i of lines) seen.add(i);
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
			const lines = await command(page).evaluate((el) => {
				const s = getComputedStyle(el);
				return (
					(el.clientHeight -
						Number.parseFloat(s.paddingTop) -
						Number.parseFloat(s.paddingBottom)) /
					Number.parseFloat(s.lineHeight)
				);
			});
			expect(lines, where).toBeCloseTo(4, 1);
			// The agent's reason is under the edge.
			const edge = card(page).locator("[data-goes-on]");
			await expect(edge, where).toHaveCSS("box-shadow", /0px -1px 0px 0px/);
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

	test("Needs stands directly under the command and Runs in after it, with its full path", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await expect(card(page).locator("dt")).toHaveText(["Needs", "Runs in"]);
		const [is, needs] = [
			await boxOf(command(page)),
			await boxOf(card(page).locator("dt").first()),
		];
		expect(needs.y - (is.y + is.height)).toBeLessThan(8);
		await card(page).getByText("the project folder").hover();
		await expect(page.locator("[data-slot=tooltip-content]")).toHaveText(
			"/data/riboswitch-study",
		);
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
		await page.keyboard.press("Home");
		await more(page).click();
		await drawn(page);
		expect(await reason(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(
			20,
		);
		await resizeTo(page, 960, 540);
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
		await expect(said).toHaveCSS("border-left-width", "2px");
		await expect(said).toHaveCSS("white-space", "normal");
		// Nor for whoever hears it or copies it.
		expect(await said.evaluate((el) => el.textContent)).not.toMatch(/[\r\n]/);
		const label = card(page).getByText("In the agent's words");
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
	test("each says what it does to the turn, as its description and in a tooltip that lies on none of them", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		const says = {
			"Allow once": "The agent does this once and goes on.",
			"Allow for this session":
				"“For this session”: exactly this command, each time without this session's limits, until the session ends or you revoke it.",
			"Deny…": "The agent goes on without it.",
			"Deny and stop": "Stops the agent. What it did so far stays.",
		};
		const tip = page.locator("[data-slot=tooltip-content]");
		for (const name of ANSWERS) {
			await expect(answer(page, name)).toHaveAccessibleDescription(says[name]);
			await page.mouse.move(600, 400, { steps: 4 });
			await expect(tip).toHaveCount(0);
			await answer(page, name).hover();
			await expect(tip).toContainText(says[name]);
			const t = await boxOf(tip);
			for (const other of ANSWERS) {
				const b = await boxOf(answer(page, other));
				expect(
					t.x < b.x + b.width &&
						t.x + t.width > b.x &&
						t.y < b.y + b.height &&
						t.y + t.height > b.y,
					`the tooltip of ${name} lies on ${other}`,
				).toBe(false);
			}
		}
	});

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
			await openShell(page, { ...WIDE, theme });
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
			await settle(page);
			expect(new Set(await edge()).size).toBe(1);
			await live(page);
			await expect
				.poll(async () => Math.min(...(await edge())))
				.toBeGreaterThanOrEqual(3);
		});

	test("the line under them has two lines at most, and stays the description where it has no room", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		expect((await boxOf(under(page))).height).toBeLessThanOrEqual(2 * 16);
		expect(
			await under(page).evaluate((el) => el.scrollHeight - el.clientHeight),
		).toBeLessThanOrEqual(1);
		await openShell(page, { width: 900, height: 640, requests: "long" });
		await expect(under(page)).toBeHidden();
		await expect(
			answer(page, "Allow for this session"),
		).toHaveAccessibleDescription(/^“For this session”: exactly this command/);
	});
});

test.describe("why it is denied", () => {
	const why = (page: Page) => card(page).getByLabel("Why (optional)");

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
		await expect(records(page)).toContainText("no network today");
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
		await expect(slot(page, "turn-summary")).toHaveCount(1);
	});
});

test.describe("what is recorded is what was pressed", () => {
	const summary = (page: Page) => slot(page, "turn-summary").last();
	for (const [name, words] of [
		["Allow once", /^You allowed this once · \d\d:\d\d$/],
		[
			"Allow for this session",
			/^You allowed this for the session · \d\d:\d\d$/,
		],
		["Deny and stop", /^You denied this and stopped the turn · \d\d:\d\d$/],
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
				// One answer, one record.
				await expect(records(page)).toHaveText([words]);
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
			await expect(records(page)).toHaveText(
				/^You denied this · \d\d:\d\d: no network today$/,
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
		const why = card(page).getByLabel("Why (optional)");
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
		await expect(slot(page, "live-line")).toContainText("Waiting for your");
	});

	test("a command that is asked again waits like every other", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await live(page);
		await answer(page, "Deny…").click();
		await page.keyboard.type("no");
		await page.keyboard.press("Enter");
		await expect(heading(page)).toContainText("Asked again: ");
		// The command has been in view by then: only the second holds the answer back.
		await page.waitForTimeout(400);
		await page.mouse.click(...(await middle(answer(page, "Allow once"))));
		await page.waitForTimeout(100);
		await expect(records(page)).toHaveCount(1);
		await expect(under(page)).not.toContainText("Not allowed yet");
		await waits(page);
		// The whole second, by the page's own clock.
		const waited = await card(page).evaluate(
			(el) =>
				new Promise<number>((resolve) => {
					const from = performance.now();
					const look = () =>
						el.hasAttribute("data-settling")
							? requestAnimationFrame(look)
							: resolve(performance.now() - from);
					look();
				}),
		);
		expect(waited).toBeGreaterThan(800);
		expect(waited).toBeLessThan(1600);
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
		await expect(slot(page, "live-line")).toContainText("Waiting for your");
	});

	test("what the card says is there to be seen", async ({ page }) => {
		await openShell(page, WIDE);
		for (const text of [
			"Agent (Codex) asks to run a command",
			"pip install umap-learn==0.5.7",
			"Needs",
			"to run without",
			"Runs in",
			"the project folder",
			"In the agent's words",
			"UMAP is not installed.",
			"exactly this command, each time without",
		]) {
			const at = card(page)
				.locator(":not([hidden])")
				.getByText(text, { exact: false })
				.and(page.locator(":not([hidden])"))
				.first();
			await expect(at, text).toBeInViewport({ ratio: 1 });
			await expect(at, text).toBeVisible();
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
				text,
			).toBe(true);
		}
	});

	test("the summary counts what was denied", async ({ page }) => {
		test.setTimeout(45_000);
		await openShell(page, WIDE);
		for (let i = 0; i < 2; i++) {
			await live(page);
			await answer(page, "Deny…").click();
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
