import { expect, type Page, test } from "@playwright/test";
import {
	DEV,
	FIVE_WINDOWS,
	gridOf,
	MOD,
	openShell,
	region,
	settle,
	THEMES,
	toggle,
} from "./shell-page";

// The look of the shell's frame, measured (docs/design/design-system.md, section 4, "One grid", and section 5, "States every
// control has"): one inset at both sides of every region, first lines that meet, rows whose contents are centred, cards that float
// 12 px from the edges, targets of 24 px, and toggles that show that they are on.
test.use({ baseURL: DEV });

/** Where text and the outermost controls of a region start and end. */
const INSET = 16;
/** A row of a list, and any control that is only its words until it is pointed at, starts here; its words start on the inset. */
const ROW_INSET = 8;
/** The last glyph of a line without words ends between the inset and this: buttons of 28 and 32 px stand in one column. */
const LAST_GLYPH = 18;
const CARD = 12;
const TITLE_ROW = 44;
const TARGET = 24;
/** The controls of a bar. */
const BAR = [28, 32];

type Band = (typeof FIVE_WINDOWS)[number]["band"];
type State = [name: string, open: (page: Page) => Promise<unknown>];

const press = async (page: Page, ...names: Parameters<typeof toggle>[1][]) => {
	for (const name of names) await toggle(page, name).click();
};
/** Everything closed that can be closed, then everything open that can be open at once, then each sheet. */
const STATES: Record<Band, State[]> = {
	wide: [
		["as it opens", async () => undefined],
		["all closed", (page) => press(page, "sidebar", "agent")],
		["all open", (page) => press(page, "dock", "inspector")],
	],
	medium: [
		["as it opens", async () => undefined],
		["all closed", (page) => press(page, "agent")],
		["all open", (page) => press(page, "dock", "inspector")],
		["the sidebar's sheet", (page) => press(page, "sidebar")],
	],
	narrow: [
		["the canvas", async () => undefined],
		["the agent panel", (page) => page.keyboard.press(`${MOD}+Shift+A`)],
		["the sidebar's sheet", (page) => press(page, "sidebar")],
		["the lower panel's sheet", (page) => press(page, "dock")],
		["the inspector's sheet", (page) => press(page, "inspector")],
	],
};

/** What is wrong with the grid of the page as it is drawn now; nothing, when it is as the document says. */
async function wrong(page: Page): Promise<string[]> {
	const out: string[] = [];
	const say = (where: string, what: string, is: number, not: string | number) =>
		out.push(`${where}: ${what} ${Math.round(is * 10) / 10}, not ${not}`);
	const near = (a: number, b: number) => Math.abs(a - b) <= 0.6;
	const regions = await gridOf(page);
	// With all closed that can be closed there are the title row and the canvas.
	expect(regions.length).toBeGreaterThanOrEqual(2);
	const inspector = await region(page, "inspector").evaluateAll((all) =>
		all[0]?.matches(':not([role="dialog"], [hidden])')
			? all[0].getBoundingClientRect().width
			: 0,
	);

	// The slide-over's first row is the title row's: the sidebar's toggle lies over it, and it holds nothing of its own.
	const over = await region(page, "sidebar").evaluateAll(
		(all) => all[0]?.getAttribute("role") === "dialog",
	);
	let lines = 0;
	for (const r of regions) {
		const empty = r.name === "sidebar" && over ? 1 : 0;
		const last = Math.max(...r.held.map((h) => h.line));
		for (let n = 0; n <= last; n++) {
			const line = r.held.filter((h) => h.line === n);
			if (line.length === 0) continue;
			lines++;
			const where = `${r.name}, line ${n + 1}`;
			// The first line of every region is the title row's height, and the viewer's bar under the tabs is as high again.
			const bar =
				n + empty === 0 ||
				(r.name === "canvas" && (n === 1 || line[0].part === "foot"));
			const middle = line[0].middle;
			// The composer strip stands at the canvas's foot and has no first row of its own.
			if (n + empty === 0 && r.name !== "strip" && !near(middle, TITLE_ROW / 2))
				say(where, "its middle is at", middle, TITLE_ROW / 2);
			if (r.name === "canvas" && n === 1 && line[0].part === "head")
				if (!near(middle, TITLE_ROW * 1.5))
					say(where, "its middle is at", middle, TITLE_ROW * 1.5);
			for (const h of line) {
				if (h.control && (h.width < TARGET - 0.1 || h.height < TARGET - 0.1))
					out.push(
						`${where}: ${h.what} is ${h.width} × ${h.height}, less than ${TARGET}`,
					);
				if (Math.abs(h.middle - middle) > 1.1)
					say(where, `${h.what} has its middle at`, h.middle, middle);
				// The mark that closes a tab lies in the tab.
				if (
					bar &&
					h.control &&
					!h.what.includes('"Close Stand-in') &&
					!BAR.some((high) => near(h.height, high))
				)
					say(where, `${h.what} is high`, h.height, BAR.join(" or "));
				if (h.icon && bar && h.right < 40 && h.width !== h.height)
					say(where, `${h.what} is wide`, h.width, h.height);
			}
			// It starts on the inset: its words or its glyph, or, where it is seen as a box, the box. What stands well to the right
			// starts where it starts: after the window's own buttons, or set to the other end.
			const first = line.reduce((a, b) => (b.left < a.left ? b : a));
			if (first.from < 40) {
				const row = near(first.left, ROW_INSET) || near(first.left, INSET);
				if (!near(first.from, INSET) && !(first.filled && row))
					say(where, `${first.what} starts at`, first.from, INSET);
				if (first.control && !row)
					say(where, `${first.what} has its edge at`, first.left, ROW_INSET);
			}
			// It ends on it too, with the last button without words in the column of the title row's.
			const beside =
				r.name === "canvas" && line[0].part === "body" ? inspector : 0;
			const end = line.reduce((a, b) => (b.right < a.right ? b : a));
			const to = end.to - beside;
			if (to < 40) {
				const atInset =
					near(to, INSET) || (end.filled && near(end.right - beside, INSET));
				const icon = end.icon && to >= INSET - 0.6 && to <= LAST_GLYPH + 0.6;
				if (!atInset && !icon) say(where, `${end.what} ends at`, to, INSET);
			}
		}
		for (const card of r.cards) {
			if (!near(card.left, CARD)) say(r.name, "a card is at", card.left, CARD);
			if (!near(card.right, CARD))
				say(r.name, "a card ends at", card.right, CARD);
		}
		lines += r.boxes.length + r.cards.length;
		for (const { what, left, right } of r.boxes) {
			// A message of the person's is as wide as its words, and stands at the right.
			if (what !== "person-message" && !near(left, INSET))
				say(r.name, `${what} starts at`, left, INSET);
			if (!near(right, INSET)) say(r.name, `${what} ends at`, right, INSET);
		}
		const lowest = Math.min(...r.cards.map((card) => card.under));
		if (r.cards.length > 0 && !near(lowest, CARD))
			say(r.name, "under its last card is", lowest, CARD);
	}
	// The agent panel on its own is a few lines, one box and two cards.
	return lines > 6 ? out : [`looked at ${lines} lines, boxes and cards only`];
}

for (const { width, height, band } of FIVE_WINDOWS)
	for (const [name, open] of STATES[band])
		test(`one grid at ${width} × ${height}, ${name}`, async ({ page }) => {
			await openShell(page, { width, height });
			await open(page);
			await page.mouse.move(width / 2, 4);
			await settle(page);
			expect(await wrong(page)).toEqual([]);
		});

/**
 * The controls whose focus ring is cut off: by a part that clips what is outside it, or by the window. A divider is left out:
 * it is as long as its region, and shows focus on its line.
 */
async function cutRings(page: Page) {
	// After a press with a pointer no ring shows until the next key. This one does nothing.
	await page.keyboard.press("F9");
	return page.evaluate(() => {
		const out: string[] = [];
		let looked = 0;
		const sheet = document.querySelector('[role="dialog"]');
		for (const el of (sheet ?? document).querySelectorAll<HTMLElement>(
			'button, input, textarea, [tabindex="0"]',
		)) {
			if (
				el.getClientRects().length === 0 ||
				el.closest("[inert]") ||
				el.matches('[role="separator"]')
			)
				continue;
			el.focus({ focusVisible: true } as FocusOptions);
			if (document.activeElement !== el) continue;
			looked++;
			const s = getComputedStyle(el);
			const width = Number.parseFloat(s.outlineWidth);
			const name = el.getAttribute("aria-label") ?? el.textContent;
			// The message's field has no ring of its own: the card it is in shows that the person is in it.
			if (el.matches("[data-slot=message-field]")) {
				const card = el.closest(
					"[data-slot=composer], [data-slot=composer-one-row] > [data-low]",
				);
				const line = card && getComputedStyle(card).boxShadow;
				if (!line?.includes("0px 0px 0px 1.5px"))
					out.push(`${name}: no line around its card`);
				continue;
			}
			if (s.outlineStyle === "none" || width < 2) {
				out.push(`${name}: no ring`);
				continue;
			}
			const reach = width + Number.parseFloat(s.outlineOffset);
			const b = el.getBoundingClientRect();
			const cut = (c: {
				left: number;
				top: number;
				right: number;
				bottom: number;
			}) =>
				Math.max(
					c.left - (b.left - reach),
					c.top - (b.top - reach),
					b.right + reach - c.right,
					b.bottom + reach - c.bottom,
				);
			let worst = cut({
				left: 0,
				top: 0,
				right: innerWidth,
				bottom: innerHeight,
			});
			for (let up = el.parentElement; up; up = up.parentElement)
				if (getComputedStyle(up).overflow !== "visible")
					worst = Math.max(worst, cut(up.getBoundingClientRect()));
			// Half a pixel is the rounding of a row that is an odd number of pixels high.
			if (worst > 0.55) out.push(`${name}: ${Math.round(worst * 10) / 10} px`);
		}
		return looked > 2 ? out : [`looked at ${looked} only`];
	});
}

for (const { width, height, band } of FIVE_WINDOWS)
	for (const [name, open] of STATES[band])
		test(`no focus ring is cut off at ${width} × ${height}, ${name}`, async ({
			page,
		}) => {
			await openShell(page, { width, height });
			await open(page);
			await settle(page);
			expect(await cutRings(page)).toEqual([]);
		});

test("a region's body has room for the ring of its first and its last control", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await press(page, "dock", "inspector");
	await settle(page);
	const room = await page.evaluate(() =>
		["sidebar", "agent", "inspector", "dock"].map((name) => {
			const body = [
				...document.querySelectorAll<HTMLElement>(`[data-region="${name}"] *`),
			].find((el) => getComputedStyle(el).overflowY === "auto") as HTMLElement;
			// What a view that starts and ends with a control would put there.
			const [first, last] = ["First", "Last"].map((words) => {
				const b = document.createElement("button");
				b.textContent = words;
				b.style.display = "block";
				return b;
			});
			body.prepend(first);
			body.append(last);
			const edge = () => body.getBoundingClientRect();
			first.focus();
			const above = first.getBoundingClientRect().top - edge().top;
			last.focus();
			const below = edge().bottom - last.getBoundingClientRect().bottom;
			return { name, above, below };
		}),
	);
	// The ring reaches 4 px; a scroll position is a whole number of pixels.
	for (const { name, above, below } of room) {
		expect(above, `${name}, above the first`).toBeGreaterThanOrEqual(3.5);
		expect(below, `${name}, below the last`).toBeGreaterThanOrEqual(3.5);
	}
});

test("the names, headers and bars of the frame are not selectable text; what the regions hold is, and a field is typed in as ever", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await press(page, "dock", "inspector");
	await settle(page);
	/** What a double click on these words selects. */
	const selected = async (words: ReturnType<Page["getByText"]>) => {
		await page.evaluate(() => getSelection()?.removeAllRanges());
		await words.dblclick({ position: { x: 20, y: 10 } });
		const found = await page.evaluate(() => getSelection()?.toString().trim());
		// The project's name opens a menu, which has the page until it is closed.
		if (await page.getByRole("menu").count())
			await page.keyboard.press("Escape");
		await expect(page.getByRole("menu")).toHaveCount(0);
		return found;
	};
	const bar = page.locator('[data-region="canvas"]');
	for (const words of [
		region(page, "sidebar").getByText("Stand-in alpha"),
		region(page, "sidebar").getByText("New session"),
		region(page, "sidebar").getByRole("heading", { name: "Data" }),
		region(page, "inspector").getByRole("heading", { name: "Inspector" }),
		region(page, "agent").getByText("Agent 1 · Stand-in session"),
		region(page, "dock").getByRole("tab", { name: "Jobs" }),
		bar.getByText("Stand-in selection bar"),
		bar.getByText("Stand-in viewer", { exact: true }).last(),
		page.locator("[data-slot=running-jobs]"),
	])
		expect(await selected(words), String(words)).toBe("");
	expect(
		await selected(page.getByText("Viewer row 3", { exact: true })),
	).not.toBe("");
	expect(
		await selected(page.getByText("Property 2", { exact: true })),
	).not.toBe("");
	const field = page.getByLabel("Stand-in editor");
	await field.fill("words");
	await field.dblclick();
	await page.keyboard.type("other");
	await expect(field).toHaveValue("other");
	expect(
		await field.evaluate((el) => getComputedStyle(el).userSelect),
	).not.toBe("none");
});

test("the rows round the lower panel's divider keep their height when it opens", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	const last = async () => {
		const canvas = (await gridOf(page)).find((r) => r.name === "canvas");
		return (canvas?.held ?? [])
			.filter((h) => h.part === "foot")
			.map((h) => [h.what, h.height, h.under]);
	};
	const closed = await last();
	expect(closed.length).toBeGreaterThanOrEqual(2);
	await press(page, "dock");
	await expect(region(page, "dock")).toBeVisible();
	expect(await last()).toEqual(closed);
});

test("a row that has to grow for what it holds still keeps it off the divider", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await press(page, "dock");
	await expect(region(page, "dock")).toBeVisible();
	// As a person's own text spacing does (WCAG 1.4.12): the rows' least heights are no longer enough.
	const distances = await page.evaluate(() => {
		const divider = document
			.querySelector('[data-region-divider="dock"]')
			?.getBoundingClientRect();
		const line = divider ? divider.y + divider.height / 2 : 0;
		const above = [...document.querySelectorAll("button")].find(
			(b) => b.textContent === "Stand-in selection control",
		) as HTMLElement;
		const below = document.querySelector(
			'[data-region="dock"] [role="tab"]',
		) as HTMLElement;
		for (const el of [above, below]) el.style.minHeight = "40px";
		return [
			line - above.getBoundingClientRect().bottom,
			below.getBoundingClientRect().top - line,
		];
	});
	for (const distance of distances) expect(distance).toBeGreaterThanOrEqual(4);
});

test.describe("with a coarse pointer", () => {
	test.use({ hasTouch: true });
	test("the rows round the lower panel's divider grow, and their contents stay in the middle", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await press(page, "dock");
		await expect(region(page, "dock")).toBeVisible();
		const grid = await gridOf(page);
		const held = (name: string) =>
			grid.find((r) => r.name === name)?.held ?? [];
		// 12 px above and below the divider's centre, less half of its line.
		const under = held("canvas").filter((h) => h.part === "foot" && h.control);
		const over = held("dock").filter((h) => h.line === 0);
		expect([under.length > 0, over.length > 3]).toEqual([true, true]);
		for (const h of under) expect(h.under, h.what).toBeGreaterThanOrEqual(11.5);
		for (const h of over) {
			expect(h.middle - h.height / 2, h.what).toBeGreaterThanOrEqual(11.5);
			expect(Math.abs(h.middle - over[0].middle), h.what).toBeLessThan(1.1);
		}
		// The regions side by side have no divider above their first rows: those are as high as ever.
		for (const name of ["sidebar", "canvas", "agent"])
			expect(held(name)[0]?.middle, name).toBeCloseTo(TITLE_ROW / 2, 0);
	});
});

for (const theme of THEMES)
	test(`${theme} theme: a toggle that is on has its glyph filled and is as bare as one that is off; both have the well while they are pointed at`, async ({
		page,
	}) => {
		const states = () =>
			page.evaluate(() => {
				const probe = document.createElement("i");
				document.body.append(probe);
				const colour = (value: string) => {
					probe.style.backgroundColor = value;
					return getComputedStyle(probe).backgroundColor;
				};
				const names: Record<string, string> = {
					[colour("var(--select-wash)")]: "wash",
					[colour("var(--ink-2)")]: "sheet",
					[colour("transparent")]: "none",
				};
				names[colour("var(--ink-3)")] = "well";
				names[colour("var(--ink-4)")] = "well";
				const tones = {
					[colour("var(--chalk)")]: "words",
					[colour("var(--quiet)")]: "quiet",
					[colour("var(--word-2)")]: "second",
				};
				const ring = `${colour("var(--outline)")} 0px 0px 0px 1px inset`;
				const out = [
					...document.querySelectorAll<HTMLElement>(
						// The pin of a chip is not one of the frame's: it keeps its wash and its ring.
						"[data-shell] [aria-pressed]:not([data-slot=ref-chip] *)",
					),
				]
					.filter((el) => el.getClientRects().length > 0)
					.map((el) => {
						const s = getComputedStyle(el);
						return {
							name: el.getAttribute("aria-label") ?? el.textContent,
							on: el.getAttribute("aria-pressed") === "true",
							part: el.closest("[data-slot=main-switch]") !== null,
							fill: names[s.backgroundColor],
							glyph: el.querySelector("[data-slot=filled]")
								? "filled"
								: el.querySelector("svg")
									? "outlined"
									: "none",
							tone: tones[s.color],
							ring: s.boxShadow.includes(ring),
							bars: ["::before", "::after"].filter(
								(pseudo) => getComputedStyle(el, pseudo).content !== "none",
							),
						};
					});
				probe.remove();
				return out;
			});
		const seen = { on: 0, off: 0 };
		for (const [width, height] of [
			[1360, 860],
			[720, 900],
		] as const) {
			await openShell(page, { width, height, theme });
			if (width === 1360) await press(page, "inspector");
			await page.mouse.move(width / 2, height / 2);
			for (const t of await states()) {
				seen[t.on ? "on" : "off"]++;
				// The half of the switch that is pressed is a piece of the sheet, in a trough.
				expect(t, `${t.name} at ${width}`).toEqual({
					...t,
					fill: t.on && t.part ? "sheet" : "none",
					glyph: t.part ? "none" : t.on ? "filled" : "outlined",
					tone: t.on ? "words" : t.part ? "second" : "quiet",
					ring: false,
					bars: [],
				});
			}
			if (width === 1360)
				for (const name of ["sidebar", "dock", "inspector"] as const) {
					await toggle(page, name).hover();
					const [at] = (await states()).filter((t) => t.fill === "well");
					expect(at?.name, `${name} under the pointer`).toBe(
						await toggle(page, name).getAttribute("aria-label"),
					);
				}
		}
		// The title row's three and the inspector's; and in the narrow layout three with the two halves of the switch.
		expect(seen).toEqual({ on: 4, off: 5 });
	});

for (const [width, height] of [
	[960, 1080],
	[900, 640],
	[720, 900],
] as const)
	test(`behind a sheet everything is dimmed, at ${width} × ${height} with the lower panel open too`, async ({
		page,
	}) => {
		await openShell(page, { width, height });
		if (width >= 868) await press(page, "dock");
		await press(page, "sidebar");
		await settle(page);
		const bright = await page.evaluate(() => {
			const sheet = document.querySelector('[role="dialog"]');
			const scrim = document.querySelector('[data-slot="scrim"]');
			const s = scrim?.getBoundingClientRect();
			if (!sheet || !scrim || !s) return ["no sheet"];
			const edge = sheet.getBoundingClientRect().right;
			const out: string[] = [];
			let looked = 0;
			for (const el of document.querySelectorAll(
				'[data-region="canvas"] *, [data-region="dock"] *, [data-region="agent"] *, [data-slot="title-end"] *',
			)) {
				const b = el.getBoundingClientRect();
				const x = (Math.max(b.left, edge) + b.right) / 2;
				const y = (b.top + b.bottom) / 2;
				if (b.width === 0 || x <= edge || y >= s.bottom) continue;
				looked++;
				// Scrolled out of sight in the part that holds it.
				let gone = false;
				for (let up = el.parentElement; up && !gone; up = up.parentElement) {
					if (getComputedStyle(up).overflowY === "visible") continue;
					const c = up.getBoundingClientRect();
					gone = y < c.top || y > c.bottom;
				}
				if (!gone && document.elementFromPoint(x, y) !== scrim)
					out.push(el.outerHTML.slice(0, 80));
			}
			return looked > 20 ? out : [`looked at ${looked} only`];
		});
		expect(bright).toEqual([]);
	});
