// The title row (docs/design/design-system.md, section 4): its two ends never change their place, whatever is open; what lies
// beside them leaves exactly the room they take; and what it tells of the agent, of running jobs and of No limits leads where it
// says. And the line under it, for what stops the workspace.
import { expect, type Page, test } from "@playwright/test";
import {
	box,
	choose,
	DEV,
	layoutKey,
	MOD,
	openShell,
	region,
	resizeTo,
	settle,
	toggle,
} from "./shell-page";

test.use({ baseURL: DEV });

const slot = (page: Page, name: string) =>
	page.locator(`[data-slot="${name}"]`);
const boxOf = async (page: Page, name: "sidebar" | "dock" | "agent") => {
	const b = await toggle(page, name).boundingBox();
	if (!b) throw new Error(`no toggle of the ${name}`);
	return b;
};

test.describe("the controls at the two ends stand still", () => {
	for (const [buttons, x] of [
		[undefined, 84],
		["none", 8],
	] as const)
		test(`the sidebar's toggle is at ${x} px, ${buttons ? "with no buttons of the window in the page" : "right of the window's own buttons"}, open, closed, lying over and below 868 px`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860, buttons });
			const place = { x, y: 6, width: 32, height: 32 };
			const states = async (what: string) =>
				expect(await boxOf(page, "sidebar"), what).toEqual(place);
			await states("open");
			await toggle(page, "sidebar").click();
			await expect(region(page, "sidebar")).toBeHidden();
			await states("closed");
			await resizeTo(page, 1000, 860);
			await states("medium");
			await toggle(page, "sidebar").click();
			await settle(page);
			await expect(page.getByRole("dialog", { name: "Project" })).toBeVisible();
			await states("over the window");
			// It is above the sheet and the scrim, and closes what it opened.
			await toggle(page, "sidebar").click();
			await expect(region(page, "sidebar")).toBeHidden();
			await resizeTo(page, 640, 860);
			await states("narrow");
		});

	test("the controls at the right end stay under the pointer while regions open and close, and a second press undoes the first", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860, limits: "none" });
		const places = async () => ({
			dock: await boxOf(page, "dock"),
			agent: await boxOf(page, "agent"),
		});
		const before = await places();
		// The last one ends 10 px from the window's edge, with its glyph in the column of the icon buttons under it.
		expect(before.agent.x + before.agent.width).toBe(1350);
		expect(before.agent.x - before.dock.x).toBe(34);
		for (const press of ["agent", "dock", "sidebar", "inspector"] as const) {
			await toggle(page, press).click();
			await settle(page);
			expect(await places(), `${press}, once`).toEqual(before);
			await toggle(page, press).click();
			await settle(page);
			expect(await places(), `${press}, twice`).toEqual(before);
		}
	});

	for (const width of [1360, 1180, 1000, 868])
		test(`what stands beside them leaves their room at ${width} px: no tab and no control of the agent panel lies under a control of the title row`, async ({
			page,
		}) => {
			const under = () =>
				page.evaluate(() => {
					const over = [
						...document.querySelectorAll<HTMLElement>(
							'[data-region="titlerow"] button, [data-slot="no-limits"], [data-stand-in-buttons]',
						),
					].map((el) => el.getBoundingClientRect());
					/** What is drawn of it: a tab that is scrolled out of the strip is not there, nor a line of the turns above them. */
					const drawn = (el: HTMLElement) => {
						const b = el.getBoundingClientRect();
						let { left, right, top, bottom } = b;
						for (let up = el.parentElement; up; up = up.parentElement)
							if (getComputedStyle(up).overflowX !== "visible") {
								const clip = up.getBoundingClientRect();
								left = Math.max(left, clip.left);
								right = Math.min(right, clip.right);
								top = Math.max(top, clip.top);
								bottom = Math.min(bottom, clip.bottom);
							}
						return { left, right, top, bottom };
					};
					return [
						...document.querySelectorAll<HTMLElement>(
							'[data-region="canvas"] button, [data-region="canvas"] [role="tab"], [data-region="agent"] button, [data-region="sidebar"] button',
						),
					]
						.filter((el) => el.getClientRects().length > 0)
						.filter((el) => {
							const b = drawn(el);
							return over.some(
								(o) =>
									b.left < b.right &&
									b.top < b.bottom &&
									b.left < o.right &&
									b.right > o.left &&
									b.top < o.bottom &&
									b.bottom > o.top,
							);
						})
						.map((el) => el.getAttribute("aria-label") ?? el.textContent);
				});
			await openShell(page, { width, height: 800, limits: "none" });
			expect(await under(), `${width}, as it opens`).toEqual([]);
			if (width >= 1180) await toggle(page, "sidebar").click();
			await toggle(page, "agent").click();
			await expect(slot(page, "agent-state")).toBeVisible();
			expect(await under(), `${width}, both closed`).toEqual([]);
			// With more tabs than the strip has room for, it reaches as far as it may.
			for (let n = 1; n <= 12; n++) {
				await page.keyboard.press(`${MOD}+K`);
				await page.keyboard.type(`Resource ${n}`);
				await page.keyboard.press("Enter");
				await expect(page.getByRole("dialog")).toHaveCount(0);
				// It opens a moment after the palette has gone.
				await expect(
					page.getByRole("tab", { name: `Resource ${n}`, selected: true }),
				).toBeAttached();
			}
			await expect(slot(page, "tab-list-button")).toBeVisible();
			expect(await under(), `${width}, a full strip`).toEqual([]);
		});

	test("the tabs start 12 px into the sheet beside the sidebar, and right after the sidebar's toggle without it", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const first = page.getByRole("tab").first();
		const start = async () => (await first.boundingBox())?.x ?? 0;
		expect((await start()) - 264).toBeLessThanOrEqual(12);
		await toggle(page, "sidebar").click();
		// The toggle ends at 116.
		expect(await start()).toBeGreaterThanOrEqual(118);
		expect(await start()).toBeLessThanOrEqual(122);
	});
});

test.describe("the agent's state, while its panel is closed", () => {
	const state = (page: Page) => slot(page, "agent-state");

	for (const [agent, words, spot] of [
		["needs-you", "Agent needs you", "Codex asks to run a command"],
		["working", "Agent working", "Running: python analysis/embed.py· 0:12"],
		["finished", "Agent finished", "Done · 07:12"],
	] as const)
		test(`"${words}" opens the panel at what it tells of`, async ({ page }) => {
			await openShell(page, { width: 1360, height: 860, agent });
			// With the panel open the panel says it.
			await expect(state(page)).toHaveCount(0);
			await toggle(page, "agent").click();
			await expect(state(page)).toHaveText(words);
			await state(page).click();
			await expect(region(page, "agent")).toBeVisible();
			await expect(state(page)).toHaveCount(0);
			await expect
				.poll(() => page.evaluate(() => document.activeElement?.textContent))
				.toBe(spot);
			const at = await page.evaluate(() => {
				const b = document.activeElement?.getBoundingClientRect();
				const el = document.elementFromPoint(
					(b?.left ?? 0) + 4,
					((b?.top ?? 0) + (b?.bottom ?? 0)) / 2,
				);
				return document.activeElement?.contains(el);
			});
			expect(at, "it is in sight").toBe(true);
		});

	test("an agent that does nothing says nothing, and the title row says it as soon as it changes", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860, agent: "idle" });
		await toggle(page, "agent").click();
		await expect(state(page)).toHaveCount(0);
		await choose(page, "Agent finished");
		await expect(state(page)).toHaveText("Agent finished");
	});

	test("below 868 px the switch's Agent half says it: with a dot, and in its name", async ({
		page,
	}) => {
		await openShell(page, { width: 720, height: 900 });
		await expect(state(page)).toHaveCount(0);
		const half = page.getByRole("button", {
			name: "Agent, a request is waiting",
		});
		await expect(half).toBeVisible();
		await expect(half.locator('[data-slot="attention-dot"]')).toBeVisible();
		await half.click();
		await expect(region(page, "agent")).toBeVisible();
	});
});

test("running jobs open the lower panel on Jobs, whatever tab it had, and at no jobs nothing is said", async ({
	page,
}) => {
	for (const width of [1360, 640]) {
		await openShell(page, { width, height: 860 });
		await toggle(page, "dock").click();
		await page.getByRole("tab", { name: "Terminal" }).click();
		if (width === 640) await page.keyboard.press("Shift+F6");
		if (width === 640)
			await page.getByRole("button", { name: "Close lower panel" }).click();
		const jobs = page.getByRole("button", { name: "2 jobs running" });
		// Beside the header of a panel that is 400 px wide they are their number: the session's name has the room.
		await expect(jobs).toHaveText(width === 1360 ? "2" : "2 jobs");
		await jobs.click();
		await expect(region(page, "dock")).toBeVisible();
		await expect(page.getByRole("tab", { name: "Jobs" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
	}
	await openShell(page, { width: 1360, height: 860, jobs: 0 });
	await openShell(page, { width: 1360, height: 860, jobs: 1 });
	await expect(slot(page, "running-jobs")).toHaveAccessibleName(
		"1 job running",
	);
});

test("the running jobs give way before the session's name: their word is there with the panel closed or 480 px wide", async ({
	page,
}) => {
	const jobs = slot(page, "running-jobs");
	const open = (agentWidth: number) =>
		openShell(page, {
			width: 1600,
			height: 860,
			stored: { [layoutKey("alpha")]: { version: 1, agentWidth } },
		});
	await open(479);
	await expect(jobs).toHaveText("2");
	await expect(jobs).toHaveAccessibleName("2 jobs running");
	await jobs.hover();
	await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText(
		"2 jobs running",
	);
	await toggle(page, "agent").click();
	await expect(jobs).toHaveText("2 jobs");
	const wide = await page.context().newPage();
	await openShell(wide, {
		width: 1600,
		height: 860,
		stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 480 } },
	});
	await expect(slot(wide, "running-jobs")).toHaveText("2 jobs");
	await wide.close();
});

test("No limits is a button: it says in a sentence whose commands, and opens the agent panel at that session", async ({
	page,
}) => {
	// The narrow one first: the wide one leaves the agent panel in front, and the layout is kept.
	for (const width of [640, 1360]) {
		await openShell(page, { width, height: 860, limits: "none" });
		const words = page.getByRole("button", { name: "No limits", exact: true });
		await expect(words).toHaveAccessibleDescription(
			"Commands in Agent 1 run without limits",
		);
		await words.hover();
		await expect(page.locator('[data-slot="tooltip-content"]')).toHaveText(
			"Commands in Agent 1 run without limits",
		);
		if (width === 1360) await toggle(page, "agent").click();
		await expect(region(page, "agent")).toBeHidden();
		await words.click();
		await expect(region(page, "agent")).toBeVisible();
		await expect
			.poll(() => page.evaluate(() => document.body.dataset.standInAction))
			.toBe("no limits");
		// It leads to the button that says it in the panel, and changes it.
		await expect(
			region(page, "agent").getByRole("button", { name: "Limits: No limits" }),
		).toBeFocused();
	}
});

test("No limits is in sight at every width, with the agent panel open and closed", async ({
	page,
}) => {
	for (const width of [1360, 1000, 640, 500, 320]) {
		await openShell(page, { width, height: 800, limits: "none" });
		const words = slot(page, "no-limits");
		for (const press of [false, true]) {
			if (press) await page.keyboard.press(`${MOD}+Shift+A`);
			await expect(words, `${width}`).toBeInViewport({ ratio: 1 });
			await expect(words).toContainText("No limits");
			await expect(words.locator("svg")).toBeVisible();
			// In words, and not for a screen reader alone, wherever the row has room for them.
			if (width >= 640)
				expect(
					(await words.getByText("No limits").first().boundingBox())?.width,
					`${width}`,
				).toBeGreaterThan(40);
		}
	}
});

test.describe("the line for what stops the workspace", () => {
	test("it is under the title row, across the canvas and the agent panel, pushes what is under it once, and lies over nothing", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const tab = page.getByRole("tab").first();
		const bar = page.getByRole("button", { name: "Stand-in tool" });
		const row = region(page, "sidebar").getByRole("button", {
			name: "New session",
		});
		const y = async (what: typeof tab) => (await what.boundingBox())?.y ?? 0;
		const before = [await y(tab), await y(bar), await y(row)];
		await choose(page, "Service stopped");
		const notice = slot(page, "shell-notice");
		await expect(notice).toContainText("Studio's service stopped.");
		await expect(notice).toHaveAttribute("role", "status");
		const b = await notice.boundingBox();
		expect([b?.x, b?.y, (b?.x ?? 0) + (b?.width ?? 0)]).toEqual([
			264, 44, 1360,
		]);
		const high = b?.height ?? 0;
		expect(high).toBeGreaterThanOrEqual(36);
		// The title row and the sidebar stay; what is under the line is pushed by its height and no more.
		expect(await y(tab)).toBe(before[0]);
		expect(await y(bar)).toBe(before[1] + high);
		expect(await y(row)).toBe(before[2]);
		const agent = await region(page, "agent")
			.locator("[data-region-body]")
			.boundingBox();
		expect(agent?.y).toBe(44 + high);
		// Its action does what it says, and the line goes.
		await notice.getByRole("button", { name: "Restart" }).click();
		await expect(notice).toHaveText("");
		expect(await y(bar)).toBe(before[1]);
	});

	test("the regions still keep their sizes with it, and it breaks its line in a narrow window without covering anything", async ({
		page,
	}) => {
		for (const [width, height] of [
			[1360, 860],
			[1000, 640],
			[640, 700],
			[320, 640],
		]) {
			await openShell(page, { width, height, notice: "service" });
			await toggle(page, "dock")
				.click({ timeout: 2000 })
				.catch(() => undefined);
			await settle(page);
			const canvas = await box(page, "canvas");
			const notice = await slot(page, "shell-notice").boundingBox();
			const under = await page
				.getByRole("button", { name: "Stand-in tool" })
				.boundingBox();
			expect(under?.y, `${width}`).toBeGreaterThanOrEqual(
				(notice?.y ?? 0) + (notice?.height ?? 0),
			);
			expect((canvas?.y ?? 0) + (canvas?.height ?? 0)).toBeLessThanOrEqual(
				height,
			);
		}
	});
});

test("under forced colours the toggles that are on, the pressed half of the switch and the dots are still drawn", async ({
	page,
}) => {
	await page.emulateMedia({ forcedColors: "active" });
	const outlined = (name: string) =>
		page.locator(name).evaluate((el) => {
			const s = getComputedStyle(el);
			return (
				s.outlineStyle === "solid" && Number.parseFloat(s.outlineWidth) >= 2
			);
		});
	await openShell(page, { width: 1360, height: 860 });
	await page.mouse.move(700, 400);
	expect(await outlined('[data-toggle="sidebar"]')).toBe(true);
	expect(await outlined('[data-toggle="dock"]')).toBe(false);
	await toggle(page, "agent").click();
	const seen = await slot(page, "agent-state")
		.locator("span")
		.first()
		.evaluate((el) => {
			const ground = document.createElement("i");
			ground.style.backgroundColor = "Canvas";
			document.body.append(ground);
			const canvas = getComputedStyle(ground).backgroundColor;
			ground.remove();
			return getComputedStyle(el).backgroundColor !== canvas;
		});
	expect(seen).toBe(true);
	await openShell(page, { width: 720, height: 900 });
	expect(
		await outlined('[data-slot="main-switch"] [aria-pressed="true"]'),
	).toBe(true);
	expect(
		await outlined('[data-slot="main-switch"] [aria-pressed="false"]'),
	).toBe(false);
});

test("under forced colours a glyph has the colour of the words beside it, so that none is a faint grey", async ({
	page,
}) => {
	await page.emulateMedia({ forcedColors: "active" });
	await openShell(page, {
		width: 1360,
		height: 860,
		limits: "none",
		notice: "service",
	});
	await toggle(page, "inspector").click();
	await toggle(page, "dock").click();
	const odd = await page
		.locator("[data-shell] svg:visible")
		.evaluateAll((all) => {
			const other = all.filter(
				(el) =>
					getComputedStyle(el).color !==
					getComputedStyle(el.parentElement as Element).color,
			);
			return {
				looked: all.length,
				other: other.map((el) => el.parentElement?.outerHTML.slice(0, 120)),
			};
		});
	expect(odd.looked).toBeGreaterThan(20);
	expect(odd.other).toEqual([]);
});
