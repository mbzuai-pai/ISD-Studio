import { expect, type Page, test } from "@playwright/test";
import {
	box,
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

// The look of the shell's frame, measured (docs/design/design-system.md, section 4, "One grid for every region", and section 5,
// "States every control has"): one inset at both sides of every region, the header's words over the body's, the first rows'
// rules as one line, rows whose contents are centred, targets of 24 px, and toggles that show that they are on.
test.use({ baseURL: DEV });

const INSET = 12;
const FIRST_ROW = 36;
const TARGET = 24;
/** The controls of a first row, a toolbar and a selection bar; an icon button is a square. */
const SMALL = 28;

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
		["the dock's sheet", (page) => press(page, "dock")],
		["the inspector's sheet", (page) => press(page, "inspector")],
	],
};

/** What is wrong with the grid of the page as it is drawn now; nothing, when it is as the document says. */
async function wrong(page: Page): Promise<string[]> {
	const out: string[] = [];
	const say = (where: string, what: string, is: number, not: number) =>
		out.push(`${where}: ${what} ${Math.round(is * 10) / 10}, not ${not}`);
	const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
	const regions = (await gridOf(page)).filter((r) => r.name !== "rail");
	expect(regions.length).toBeGreaterThanOrEqual(3);
	const inspector = await box(page, "inspector");
	const beside =
		inspector !== null &&
		(await region(page, "inspector").evaluate(
			(el) => !el.matches('[role="dialog"]'),
		));

	// The first rows of the regions side by side end in one line.
	const canvasTop = 40;
	for (const r of regions) {
		if (r.name === "topbar" || r.name === "status") continue;
		if (!near(r.firstRow, FIRST_ROW))
			say(r.name, "its first row is", r.firstRow, FIRST_ROW);
		if (
			["sidebar", "canvas", "agent"].includes(r.name) &&
			!near(r.firstRule, canvasTop + FIRST_ROW)
		)
			say(r.name, "its first rule is at", r.firstRule, canvasTop + FIRST_ROW);
	}

	for (const r of regions) {
		const rows = Math.max(...r.held.map((h) => h.row)) + 1;
		for (let n = 0; n < rows; n++) {
			const held = r.held.filter((h) => h.row === n);
			const where = `${r.name}, row ${n + 1}`;
			if (held.length === 0) continue;
			for (const h of held)
				if (h.control && (h.width < TARGET - 0.1 || h.height < TARGET - 0.1))
					out.push(
						`${where}: ${h.what} is ${h.width} × ${h.height}, less than ${TARGET}`,
					);
			// A first row and the selection bar are bars of one height, with small controls of one height.
			const last = r.name === "canvas" && n === rows - 1;
			const bar = !["topbar", "status"].includes(r.name) && (n === 0 || last);
			for (const h of bar ? held : []) {
				if (h.control && !near(h.height, SMALL))
					say(where, `${h.what} is high`, h.height, SMALL);
				if (last && !near(h.above + h.height + h.below + 1, FIRST_ROW))
					say(where, "it is high", h.above + h.height + h.below, FIRST_ROW);
			}
			// Icon buttons at one edge stand in one column, from the top bar down.
			for (const h of held) {
				if (!h.icon) continue;
				if (!near(h.width, SMALL))
					say(where, `${h.what} is wide`, h.width, SMALL);
				const centre = h.right + h.width / 2;
				if (h.right < SMALL && !near(centre, INSET + SMALL / 2))
					say(where, `${h.what} has its centre at`, centre, INSET + SMALL / 2);
			}
			// Both sides. The status bar ends where its items end; the body of a viewer ends at the inspector beside it.
			const left = Math.min(...held.map((h) => h.left));
			if (!near(left, INSET)) say(where, "it starts at", left, INSET);
			const right = Math.min(...held.map((h) => h.right));
			const end =
				INSET +
				(beside && r.name === "canvas" && n === 1
					? (inspector?.width ?? 0)
					: 0);
			if (r.name === "status" ? right < end - 0.5 : !near(right, end))
				say(where, "it ends at", right, end);
			// Each line of a region starts on the inset: a line is what stands beside each other.
			const lines = new Map<number, typeof held>();
			for (const h of held) {
				const middle = h.top + h.height / 2;
				const key = [...lines.keys()].find((k) => Math.abs(k - middle) < 8);
				if (key === undefined) lines.set(middle, [h]);
				else lines.get(key)?.push(h);
			}
			for (const line of lines.values()) {
				const first = line.reduce((a, b) => (b.left < a.left ? b : a));
				// A line that is set to the right starts where it starts.
				if (first.left < 40 && !near(first.left, INSET))
					say(where, `${first.what} starts at`, first.left, INSET);
			}
			// The words of the header, of the body and of the last row have one left edge.
			if (r.name !== "topbar" && r.name !== "status") {
				const words = held.flatMap((h) => (h.words === null ? [] : [h.words]));
				const from = Math.min(...words);
				if (words.length > 0 && !near(from, INSET))
					say(where, "its words start at", from, INSET);
			}
			// A row of one line has its contents in the middle.
			if (lines.size === 1)
				for (const h of held)
					if (Math.abs(h.above - h.below) > 1.1)
						out.push(
							`${where}: ${h.what} has ${h.above} above it and ${h.below} below`,
						);
		}
	}
	return out;
}

for (const { width, height, band } of FIVE_WINDOWS)
	for (const side of band === "wide"
		? ([undefined, "left"] as const)
		: [undefined])
		for (const [name, open] of STATES[band])
			test(`one grid at ${width} × ${height}, ${name}${side ? ", the agent panel on the left" : ""}`, async ({
				page,
			}) => {
				await openShell(page, { width, height, agent: side });
				await open(page);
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
		return page.evaluate(() => getSelection()?.toString().trim());
	};
	const bar = page.locator('[data-region="canvas"]');
	for (const words of [
		region(page, "sidebar").getByRole("heading", { name: "Explorer" }),
		region(page, "inspector").getByRole("heading", { name: "Inspector" }),
		region(page, "agent").getByRole("heading", { name: "Agent panel" }),
		region(page, "dock").getByRole("tab", { name: "Jobs" }),
		bar.getByText("Stand-in selection bar"),
		bar.getByText("Stand-in viewer", { exact: true }),
		region(page, "status").getByText("Service").first(),
		region(page, "topbar").getByText("Alpha"),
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

test("the rows round the dock's divider keep their height when the dock opens", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	const last = async () => {
		const canvas = (await gridOf(page)).find((r) => r.name === "canvas");
		const row = Math.max(...(canvas?.held ?? []).map((h) => h.row));
		return (canvas?.held ?? [])
			.filter((h) => h.row === row)
			.map((h) => [h.what, h.above, h.below, h.height]);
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
	test("the rows round the dock's divider grow, and their contents stay in the middle", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await press(page, "dock");
		await expect(region(page, "dock")).toBeVisible();
		const grid = await gridOf(page);
		const dock = grid.find((r) => r.name === "dock");
		const canvas = grid.find((r) => r.name === "canvas");
		// 28 px for the control, 12 above and below it less half a line, and the rule.
		expect(dock?.firstRow).toBe(52);
		const last = Math.max(...(canvas?.held ?? []).map((h) => h.row));
		for (const h of [
			...(dock?.held ?? []).filter((h) => h.row === 0),
			...(canvas?.held ?? []).filter((h) => h.row === last),
		])
			expect(Math.abs(h.above - h.below), h.what).toBeLessThanOrEqual(1.1);
		// The regions side by side have no divider above their first rows: those are as high as ever.
		for (const name of ["sidebar", "canvas", "agent"])
			expect(grid.find((r) => r.name === name)?.firstRow, name).toBe(FIRST_ROW);
	});
});

for (const theme of THEMES)
	test(`${theme} theme: a toggle that is on has the well, a bar on its own edge and aria-pressed; one that is off has none of them`, async ({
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
				const names = {
					[colour("var(--ink-3)")]: "well",
					[colour("var(--ink-4)")]: "well",
					[colour("var(--select)")]: "bar",
					[colour("transparent")]: "none",
				};
				const out = [
					...document.querySelectorAll<HTMLElement>(
						"[data-shell] [aria-pressed]",
					),
				]
					.filter((el) => el.getClientRects().length > 0)
					.map((el) => {
						const bars = ["::before", "::after"].flatMap((pseudo) => {
							const s = getComputedStyle(el, pseudo);
							if (s.content === "none") return [];
							const n = (v: string) => Number.parseFloat(v);
							const thin = Math.min(n(s.width), n(s.height));
							// On an edge of the button, inside its box.
							const at = Math.min(...[s.left, s.right, s.top, s.bottom].map(n));
							return [`${names[s.backgroundColor]} ${thin} px at ${at}`];
						});
						return {
							name: el.getAttribute("aria-label") ?? el.textContent,
							on: el.getAttribute("aria-pressed"),
							fill: names[getComputedStyle(el).backgroundColor],
							bars,
						};
					});
				probe.remove();
				return out;
			});
		const seen = { true: 0, false: 0 };
		for (const [width, height] of [
			[1360, 860],
			[720, 900],
		] as const) {
			await openShell(page, { width, height, theme });
			if (width === 1360) await press(page, "inspector");
			await page.mouse.move(width / 2, height / 2);
			for (const t of await states()) {
				const on = t.on === "true";
				seen[on ? "true" : "false"]++;
				expect(t, `${t.name} at ${width}`).toEqual({
					name: t.name,
					on: t.on,
					fill: on ? "well" : "none",
					bars: on ? ["bar 2 px at 0"] : [],
				});
			}
		}
		// The top bar's three, the inspector's and the rail's; and the two halves of the narrow layout's switch.
		expect(seen.true).toBeGreaterThanOrEqual(5);
		expect(seen.false).toBeGreaterThanOrEqual(5);
	});

for (const [width, height] of [
	[960, 1080],
	[900, 640],
	[720, 900],
] as const)
	test(`behind a sheet everything is dimmed, at ${width} × ${height} with the dock open too`, async ({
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
				'[data-region="canvas"] *, [data-region="dock"] *, [data-region="agent"] *',
			)) {
				const b = el.getBoundingClientRect();
				const x = (Math.max(b.left, edge) + b.right) / 2;
				const y = (b.top + b.bottom) / 2;
				if (b.width === 0 || x <= edge || y >= s.bottom) continue;
				looked++;
				if (document.elementFromPoint(x, y) !== scrim)
					out.push(el.outerHTML.slice(0, 80));
			}
			return looked > 20 ? out : [`looked at ${looked} only`];
		});
		expect(bright).toEqual([]);
	});
