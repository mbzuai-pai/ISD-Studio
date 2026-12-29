import { readdirSync, readFileSync, statSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { parseColour } from "../src/design-system/colour";
import {
	DEV,
	failures,
	openGallery,
	overlay,
	panel,
	probe,
	ratio,
	ring,
	section,
	sections,
	themes,
} from "./components-page";

// The shared components of version 2.0 (docs/design/design-system.md, section 6): RefChip, PeekCard, TabStrip, Menu,
// ConfirmDialog, the marks and ListRow. The gallery at /?components shows each in every state in a dark and a light panel;
// these tests read the rendered page. Keyboard and focus are in components-keyboard.spec.ts.

test.use({ baseURL: DEV });
test.setTimeout(60_000);

// The first load of a fresh development server optimises its dependencies and reloads once.
test.beforeAll(async ({ browser }) => {
	const page = await browser.newPage({ baseURL: DEV });
	await page.goto("/?components");
	await page.waitForLoadState("networkidle");
	await page.close();
});

const here = new URL("../src/design-system/", import.meta.url);
const files = (dir: URL): string[] =>
	readdirSync(dir).flatMap((name) => {
		const child = new URL(
			name + (statSync(new URL(name, dir)).isDirectory() ? "/" : ""),
			dir,
		);
		return statSync(child).isDirectory() ? files(child) : [child.pathname];
	});
const componentFiles = [
	...files(new URL("components/", here)),
	new URL("ComponentGallery.tsx", here).pathname,
	new URL("AgentGallery.tsx", here).pathname,
];

test.describe("colour comes from tokens", () => {
	test("no component names a colour: no literal, no ramp stop, no palette colour", () => {
		const literal =
			/#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch|color-mix)\(|--ramp-\d|ramp-\d|\b(?:bg|text|border|ring|outline|fill|stroke|from|to|via|divide|shadow|decoration|accent|caret)-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-\d{2,3})?\b/;
		expect(componentFiles.length).toBeGreaterThan(8);
		for (const file of componentFiles) {
			const source = readFileSync(file, "utf8")
				// A comment may name what it avoids.
				.replace(/\/\*[\s\S]*?\*\//g, "")
				.replace(/^\s*\/\/.*$/gm, "");
			expect(source.match(literal), file).toBeNull();
		}
	});

	// The two places a named colour hides: an arbitrary value (`text-[color:gray]`, `bg-[gray]`) and an inline style
	// (`style={{ color: "gray" }}`). A system colour is how forced colours is drawn and stays; `var(--token)` is a token.
	const SYSTEM_COLOURS = new Set([
		"Canvas",
		"CanvasText",
		"Highlight",
		"HighlightText",
		"GrayText",
		"ButtonText",
		"ButtonFace",
		"LinkText",
		"Mark",
		"MarkText",
		"currentColor",
		"transparent",
		"inherit",
	]);
	const namedColours = (source: string): string[] => {
		const found: string[] = [];
		for (const m of source.matchAll(
			/\[(?:color|background-color):([A-Za-z]+)\]/g,
		))
			if (!SYSTEM_COLOURS.has(m[1])) found.push(m[0]);
		for (const m of source.matchAll(
			/\b(?:bg|text|border|ring|outline|fill|stroke|divide|decoration|accent|caret|shadow)-\[([A-Za-z]+)\]/g,
		))
			if (!SYSTEM_COLOURS.has(m[1])) found.push(m[0]);
		for (const style of source.matchAll(/style=\{\{[\s\S]*?\}\}/g))
			for (const m of style[0].matchAll(
				/\b(?:color|background|backgroundColor|borderColor|outlineColor|fill|stroke)\s*:[ \t]*(?![ \t])(?!["'`]?var\()[^,}]+/g,
			))
				found.push(m[0].trim());
		return found;
	};

	test("the check for a named colour catches what it is for, and leaves tokens and system colours alone", () => {
		for (const bad of [
			'className="text-[color:gray]"',
			'className="bg-[gray]"',
			'className="border-[color:rebeccapurple]"',
			'<i style={{ color: "gray" }} />',
			"<i style={{ background: `red` }} />",
			'<i style={{ borderColor: "#fff" }} />',
		])
			expect(namedColours(bad), bad).not.toEqual([]);
		for (const good of [
			'className="forced-colors:bg-[color:Highlight] text-[color:GrayText]"',
			'<i style={{ background: "var(--ink)" }} />',
			"<i style={{ color: `var(--ink-2)`, width: 4 }} />",
			'<i style={{ width: "min(520px, 100%)" }} />',
		])
			expect(namedColours(good), good).toEqual([]);
	});

	test("no component names a colour in an arbitrary value or an inline style", () => {
		for (const file of componentFiles) {
			const source = readFileSync(file, "utf8")
				.replace(/\/\*[\s\S]*?\*\//g, "")
				.replace(/^\s*\/\/.*$/gm, "");
			expect(namedColours(source), file).toEqual([]);
		}
	});

	test("no shipped screen uses the components, and the production bundle holds none of them", () => {
		const src = new URL("../src/", import.meta.url);
		const users = files(src).filter((file) => {
			if (file.includes("/design-system/")) return false;
			if (file.endsWith("/main.tsx")) return false;
			// The workspace shell uses the components and is a development page until piece D of #108 makes it the application;
			// workspace-production.spec.ts holds that nothing shipped imports it, and the bundle strings below still hold that none of
			// the components is in what ships. Piece D deletes this line.
			if (file.includes("/src/workspace/")) return false;
			// The viewers, too, are a development page until the canvas shows them; viewers-production.spec.ts holds that.
			if (file.includes("/src/viewers/")) return false;
			return /design-system\/components|ComponentGallery/.test(
				readFileSync(file, "utf8"),
			);
		});
		expect(users).toEqual([]);
		// `npm test` builds first. A string only the components or their gallery write must not be in what ships.
		const dist = new URL("../dist/assets/", import.meta.url);
		const shipped = readdirSync(dist)
			.filter((name) => name.endsWith(".js"))
			.map((name) => readFileSync(new URL(name, dist), "utf8"))
			.join("\n");
		for (const text of [
			"not yet viewed",
			"Close other tabs",
			"Move to a new group",
			"pointed out by",
		])
			expect(shipped.includes(text), text).toBe(false);
	});
});

for (const { theme, name } of themes) {
	test.describe(`contrast, ${theme} theme`, () => {
		for (const title of sections) {
			test(`${title}: words reach 4.5:1 and meaningful marks 3:1`, async ({
				page,
			}) => {
				await openGallery(page);
				const probes = await probe(section(page, name, title));
				// A section with nothing to measure would pass for nothing.
				expect(probes.text.length).toBeGreaterThan(3);
				expect(failures(probes)).toEqual([]);
			});
		}

		test("a menu, a tab's menu, a peek and a confirm dialog: the same limits", async ({
			page,
		}) => {
			await openGallery(page);
			const area = overlay(page, name);
			const menu = section(page, name, "Menu");
			const tabs = section(page, name, "Tab strip");
			const chips = section(page, name, "Reference chips");
			const dialogs = section(page, name, "Confirm dialog");

			await menu.getByRole("button", { name: "Dataset actions" }).click();
			await expect(
				page.getByRole("menu", { name: "Dataset actions" }),
			).toBeVisible();
			let probes = await probe(area);
			expect(probes.text.map((p) => p.what).join(" ")).toContain(
				"Nothing selected",
			);
			expect(failures(probes), "dropdown menu").toEqual([]);
			await page.keyboard.press("Escape");

			await tabs
				.getByRole("tab", { name: /Figure-2/ })
				.first()
				.click({ button: "right" });
			await expect(page.getByRole("menu", { name: /tab menu/ })).toBeVisible();
			probes = await probe(area);
			expect(failures(probes), "tab menu").toEqual([]);
			await page.keyboard.press("Escape");

			await chips.getByRole("button", { name: "RNA-007:35–52" }).hover();
			await expect(page.getByRole("tooltip")).toBeVisible();
			probes = await probe(area);
			expect(failures(probes), "peek").toEqual([]);
			await page.mouse.move(0, 0);
			await expect(page.getByRole("tooltip")).toHaveCount(0);

			await dialogs.getByRole("button", { name: "Stop a job…" }).click();
			await expect(
				page.getByRole("alertdialog", { name: "Stop job 14?" }),
			).toBeVisible();
			probes = await probe(area);
			expect(probes.text.length).toBeGreaterThan(4);
			expect(failures(probes), "confirm dialog").toEqual([]);
		});

		test("the focus ring is 2 px in --ring with a 2 px gap, inside its edge on a list's row and on a tab, and reaches 3:1 on what it sits on", async ({
			page,
		}) => {
			await openGallery(page);
			const where = panel(page, name);
			const want = await where.evaluate((el) =>
				getComputedStyle(el).getPropertyValue("--ring").trim(),
			);
			const targets = [
				section(page, name, "Reference chips").getByRole("button", {
					name: "RNA-007:35–52",
				}),
				section(page, name, "Tab strip")
					.getByRole("tab", { name: /rfam-pilot\.csv/ })
					.first(),
				section(page, name, "Menu").getByRole("button", {
					name: "Dataset actions",
				}),
				// The Explorer's row: the History list below it holds the same resource.
				section(page, name, "List row")
					.getByRole("listbox", { name: "Explorer" })
					.getByRole("option", { name: /rfam-pilot\.csv/ }),
				// A selected row: the ring lies on the wash.
				section(page, name, "List row")
					.getByRole("listbox", { name: "Selected only" })
					.getByRole("option"),
				section(page, name, "Confirm dialog").getByRole("button", {
					name: "Remove an artifact…",
				}),
				// The small buttons of a chip: remove, pin, and look again.
				section(page, name, "Reference chips").getByRole("button", {
					name: "Remove RNA-001 Stem 3 · v1 from the message",
				}),
				section(page, name, "Reference chips").getByRole("button", {
					name: "Keep this selection",
				}),
				section(page, name, "Reference chips").getByRole("button", {
					name: "Look for notes.md again",
				}),
			];
			for (const target of targets) {
				// A key press first, so that script focus is keyboard focus (`:focus-visible`), as it is for a person who tabs.
				await page.keyboard.press("Tab");
				await target.focus();
				const r = await ring(target);
				expect(r.style).toBe("solid");
				expect(r.width).toBe("2px");
				const inside = await target.evaluate((el) =>
					el.matches("[role=option], [role=tab]"),
				);
				expect(r.offset).toBe(inside ? "-2px" : "2px");
				expect(parseColour(r.colour).rgb).toEqual(parseColour(want).rgb);
				expect(
					ratio(r.colour, r.ground),
					`ring on ${await target.evaluate((el) => el.getAttribute("aria-label") ?? el.textContent)}`,
				).toBeGreaterThanOrEqual(3);
			}

			// A menu's item that the arrow keys moved to: the same ring, inside the menu (it has room for it).
			await section(page, name, "Menu")
				.getByRole("button", { name: "Dataset actions" })
				.focus();
			await page.keyboard.press("Enter");
			await expect(
				page.getByRole("menu", { name: "Dataset actions" }),
			).toBeVisible();
			await page.keyboard.press("ArrowDown");
			const item = page.getByRole("menuitem", { name: /^Rename/ });
			await expect(item).toBeFocused();
			await expect
				.poll(async () => (await ring(item)).style, {
					message: "menu item ring",
				})
				.toBe("solid");
			const r = await ring(item);
			expect(r.width).toBe("2px");
			expect(r.offset).toBe("2px");
			expect(parseColour(r.colour).rgb).toEqual(parseColour(want).rgb);
			expect(
				ratio(r.colour, r.ground),
				"ring on a menu item",
			).toBeGreaterThanOrEqual(3);
			await page.keyboard.press("Escape");
		});

		test("the item a menu highlights, and the row under the pointer, keep their words at 4.5:1", async ({
			page,
		}) => {
			await openGallery(page);
			// The first item is highlighted when a menu opens from the keyboard; then the second, with the arrow keys.
			await section(page, name, "Menu")
				.getByRole("button", { name: "Dataset actions" })
				.focus();
			await page.keyboard.press("Enter");
			const menu = page.getByRole("menu", { name: "Dataset actions" });
			await expect(menu).toBeVisible();
			await page.keyboard.press("ArrowDown");
			await expect(menu.locator("[data-highlighted]")).toHaveCount(1);
			// Past the fade that the menu opens with.
			await page.waitForTimeout(300);
			const highlighted = await probe(overlay(page, name));
			expect(highlighted.text.length).toBeGreaterThan(5);
			expect(failures(highlighted), "a highlighted menu item").toEqual([]);
			const highlightedGround = await menu
				.locator("[data-highlighted]")
				.evaluate((el) => getComputedStyle(el).backgroundColor);
			const menuGround = await menu.evaluate(
				(el) => getComputedStyle(el).backgroundColor,
			);
			// It is highlighted: its ground is not the menu's.
			expect(highlightedGround).not.toBe(menuGround);
			await page.keyboard.press("Escape");

			// A row that is under the pointer and is neither selected nor in view.
			const rows = section(page, name, "List row");
			await rows.getByRole("option", { name: /^Figure-2/ }).hover();
			await page.waitForTimeout(300);
			const hovered = await probe(rows);
			expect(failures(hovered), "a row under the pointer").toEqual([]);
			const row = rows.getByRole("option", { name: /^Figure-2/ });
			expect(
				await row.evaluate((el) => getComputedStyle(el).backgroundColor),
			).not.toBe("rgba(0, 0, 0, 0)");
		});
	});
}

test("a group of actions says how many failed and how many were denied", async ({
	page,
}) => {
	await openGallery(page);
	await expect(
		page
			.locator('[data-slot="activity-group"]')
			.getByRole("button", { name: /1 failed, 1 denied/ })
			.first(),
	).toBeVisible();
});

test("an answer that a request does not take is not offered: a line says why in its place", async ({
	page,
}) => {
	await openGallery(page);
	const card = section(page, "Dark theme", "Request card")
		.locator('[data-slot="request-card"]')
		.filter({ hasText: "asks to install a package" });
	await expect(
		card.getByRole("group", { name: "Answers" }).getByRole("button"),
	).toHaveText(["Allow oncewithout limits", "Deny…", "Deny and stop"]);
	await expect(card).toContainText(
		"Codex does not let this command be allowed for longer.",
	);
});

test.describe("names and sizes", () => {
	for (const { name } of themes) {
		test(`every control and mark has a name that says who and what (${name})`, async ({
			page,
		}) => {
			await openGallery(page);
			const snapshot = await panel(page, name).ariaSnapshot();
			const nameless = snapshot
				.split("\n")
				.filter((line) =>
					/^\s*- (button|tab|option|menuitem\w*|link|img|tablist|listbox|tooltip|dialog|checkbox|textbox)\b(?! ")/.test(
						line,
					),
				);
			expect(nameless).toEqual([]);

			const marks = section(page, name, "Marks");
			for (const label of [
				"changed by Agent 1, not yet viewed",
				"created by Agent 1, not yet viewed",
				"opened by Agent 1, not yet viewed",
				"changed, reported by Agent 1, not yet viewed",
				// A name begins with the words that are drawn (WCAG 2.5.3); what it points at follows them.
				"Agent 1 points here, to umap-embedding.csv",
				"Agent 2 points here (external), to rfam-pilot.csv",
			])
				await expect(
					marks.getByRole("img", { name: label, exact: true }),
				).toHaveCount(1);
			// A change by anyone but an agent has no mark, so nothing to name: the words are in the name of the row or the tab.
			for (const label of [
				"changed by Local tool · isd CLI, not yet viewed",
				"changed by Studio · job 14, not yet viewed",
				"changed outside Studio, not yet viewed",
				"changed by an unknown actor, not yet viewed",
			])
				await expect(marks.getByRole("img", { name: label })).toHaveCount(0);
			// The kinds row ends with the kind this Studio does not know, with the glyph of an unknown actor.
			const unknownKind = marks
				.getByText("Unknown kind", { exact: true })
				.locator("xpath=..");
			await expect(unknownKind).toHaveCount(1);
			await expect(unknownKind.locator("svg.lucide-file-question")).toHaveCount(
				1,
			);
			// A person's own change is never unseen to them: there is no mark for "You".
			await expect(
				marks.getByRole("img", { name: /changed by You/ }),
			).toHaveCount(0);

			// "s1" is a sample or a supplementary figure to a biologist: an agent is "Agent 1", whole, in every name and every word.
			const everything = await panel(page, name).evaluate((root) => {
				const words = [root.textContent ?? ""];
				for (const el of root.querySelectorAll("[aria-label], [title]"))
					words.push(
						el.getAttribute("aria-label") ?? "",
						el.getAttribute("title") ?? "",
					);
				return words.join("\n");
			});
			expect(everything).not.toMatch(/\bs[0-9]\b|Agent ·/);
			expect(everything).toMatch(/Agent 1/);
			// The badge says what it does: with the sparkle and "Agent 1" alone, three readers took it for "working on this now".
			await expect(
				marks.locator('[data-slot="highlight-badge"]').first(),
			).toHaveText("Agent 1 points here");

			// Tabs and rows read the name first, then who changed it.
			const tabs = section(page, name, "Tab strip");
			await expect(
				tabs
					.getByRole("tab", {
						name: "Figure-2, opened by Agent 1, not yet viewed",
					})
					.first(),
			).toBeVisible();
			// Unsaved edits are in the tab's own name; the dot on the close button is a picture of it.
			await expect(
				tabs.getByRole("tab", { name: "RNA-001, unsaved changes" }).first(),
			).toBeVisible();
			await expect(
				tabs.locator('[data-slot="unsaved-dot"]').first(),
			).toBeAttached();
			await expect(
				section(page, name, "List row").getByRole("option", {
					name: "Figure-2, changed by Agent 1, not yet viewed, version 4",
				}),
			).toBeVisible();
			await expect(
				tabs.getByRole("tab", { name: "Run 7, Agent 1 points here" }).first(),
			).toBeVisible();

			// A reference that is not current says so in plain words, in its name.
			const chips = section(page, name, "Reference chips");
			for (const label of [
				"Figure-2, older, version 2, now version 4",
				"Figure-2, removed, version 2 kept",
				"Figure-2, version 2 not kept",
				"notes.md, file not found",
				"RNA-009:1–20, not found in this project",
			])
				await expect(
					chips.getByRole("button", { name: label, exact: true }).first(),
				).toBeVisible();
			await expect(
				chips.getByRole("button", {
					name: "Current selection, RNA-001:35–52, follows what you select",
					exact: true,
				}),
			).toBeVisible();
			await expect(
				chips.getByRole("button", { name: "Keep this selection" }),
			).toHaveAttribute("aria-pressed", "false");
			await expect(
				chips.getByRole("button", { name: "Look for notes.md again" }),
			).toBeVisible();
		});

		test(`a stop that takes long says how long and what comes next, in full (${name})`, async ({
			page,
		}) => {
			await openGallery(page);
			const stopping = (title: "Turns" | "Composer strip") =>
				section(page, name, title).locator(
					'[data-slot=live-line][data-state="stopping"]',
				);
			const [soon, long] = [0, 1].map((n) => stopping("Turns").nth(n));
			await expect(soon).toHaveText("Stopping…");
			await expect(long).toHaveText(
				"Stopping… 0:04 If it has not stopped by 0:10, Studio shuts the agent down. You need not do anything.",
			);
			// The narrowest agent panel: the second sentence goes under the first, and neither is cut.
			for (const width of [null, "272px"]) {
				const cut = await long.evaluate((line, to) => {
					if (to) line.style.width = to;
					return [...line.querySelectorAll("span:not([aria-hidden])")]
						.filter((part) => part.scrollWidth > part.clientWidth + 1)
						.map((part) => part.textContent);
				}, width);
				expect(cut).toEqual([]);
			}
			// Its second line starts where the words of the first do, not under the dot.
			const starts = await long.evaluate((line) => {
				const words = document.createRange();
				words.selectNodeContents(line.lastElementChild as Element);
				const boxes = [...words.getClientRects()];
				const top = Math.min(...boxes.map((box) => box.top));
				const left = (of: DOMRect[]) =>
					Math.round(Math.min(...of.map((box) => box.left)));
				return [
					left(boxes.filter((box) => box.top < top + 8)),
					left(boxes.filter((box) => box.top >= top + 8)),
				];
			});
			expect(starts[1]).toBe(starts[0]);
			// The strip has one line above its field, and fewer words for it.
			await expect(stopping("Composer strip")).toHaveText(
				"Stopping… 0:04 Studio shuts it down at 0:10 if it goes on.",
			);
			expect(
				(await stopping("Composer strip").boundingBox())?.height,
			).toBeLessThan(24);
		});

		test(`the output beside a running command shows as words or not at all (${name})`, async ({
			page,
		}) => {
			await openGallery(page);
			const line = section(page, name, "Turns")
				.locator('[data-slot=live-line][data-state="running"]')
				.filter({ hasText: "200 of 412 records" })
				.first();
			const seen = (width: string) =>
				line.evaluate((live, to) => {
					live.style.width = to;
					const output = live.querySelector("[data-live-output]") as Element;
					const [own, row] = [
						output.getBoundingClientRect(),
						(output.parentElement as Element).getBoundingClientRect(),
					];
					const height =
						Math.min(own.bottom, row.bottom) - Math.max(own.top, row.top);
					return { width: height > 1 ? own.width : 0, high: live.clientHeight };
				}, width);
			const [wide, narrow] = [await seen("640px"), await seen("360px")];
			expect(wide.width).toBeGreaterThan(100);
			expect(narrow.width).toBe(0);
			expect(narrow.high).toBe(wide.high);
		});

		test(`no name in the gallery has a space before a comma or says one fact twice (${name})`, async ({
			page,
		}) => {
			await openGallery(page);
			const tree = await panel(page, name).ariaSnapshot();
			const names = [...tree.matchAll(/^\s*- (?:\w+) "([^"]*)"/gm)].map(
				(m) => m[1],
			);
			expect(names.length).toBeGreaterThan(60);
			expect(names.filter((n) => /\s,/.test(n))).toEqual([]);
			// A name is a few clauses, and no clause is repeated in it ("changed by Agent 1, ..., changed by Agent 1").
			const repeated = names.filter((n) => {
				const clauses = n.split(", ").map((part) => part.trim());
				return new Set(clauses).size !== clauses.length;
			});
			expect(repeated).toEqual([]);
		});

		test(`an answer says both what is not known of it and what else it did (${name})`, async ({
			page,
		}) => {
			await openGallery(page);
			await expect(
				panel(page, name)
					.locator("[data-slot=answer-record]")
					.filter({ hasText: "This also revoked" })
					.locator("[data-slot=answer-note]"),
			).toHaveText([
				"It is not known whether the agent got this answer: Studio's service stopped.",
				"This also revoked your approval for the session.",
			]);
		});

		test(`targets are at least 24 px, and the minimum sizes are minimums (${name})`, async ({
			page,
		}) => {
			await openGallery(page);
			const small = await panel(page, name).evaluate((root) => {
				const out: string[] = [];
				// A link in a sentence is as high as its line (WCAG 2.5.8 leaves those out).
				for (const el of root.querySelectorAll(
					'button:not([data-slot="prose-link"]), [role="tab"], [role="option"]',
				)) {
					const box = el.getBoundingClientRect();
					if (box.width === 0 || box.height === 0) continue;
					if (box.width < 24 - 0.5 || box.height < 24 - 0.5)
						out.push(
							`${el.getAttribute("aria-label") ?? el.textContent}: ${box.width}×${box.height}`,
						);
				}
				return out;
			});
			expect(small).toEqual([]);

			// The sizes are `min-height`, so that a person's text spacing can make them taller.
			const mins = await panel(page, name).evaluate((root) => {
				const min = (selector: string) =>
					[...root.querySelectorAll(selector)].map(
						(el) => getComputedStyle(el).minHeight,
					);
				return {
					strip: min('[data-slot="tab-strip"]'),
					row: min('[data-slot="list-row"]'),
					chip: min('[data-slot="ref-chip"]'),
					close: [...root.querySelectorAll('button[aria-label^="Close "]')].map(
						(el) => {
							const box = el.getBoundingClientRect();
							return `${box.width}×${box.height}`;
						},
					),
					control: min(
						'[data-slot="confirm-dialog"] button, [data-slot="tab-strip"] button[aria-label="Retry"]',
					),
					retry: [...root.querySelectorAll("button")]
						.filter((el) => el.textContent === "Retry")
						.map((el) => getComputedStyle(el).minHeight),
				};
			});
			expect(new Set(mins.strip)).toEqual(new Set(["44px"]));
			expect(new Set(mins.row)).toEqual(new Set(["32px"]));
			expect(
				[...new Set(mins.chip)].every((v) => Number.parseFloat(v) >= 24),
			).toBe(true);
			expect(new Set(mins.close)).toEqual(new Set(["24×24"]));
			expect(new Set(mins.control)).toEqual(new Set(["32px"]));
			expect(new Set(mins.retry)).toEqual(new Set(["28px"]));
		});
	}

	test("a tab has no drag handle: moving a tab is in its menu", async ({
		page,
	}) => {
		await openGallery(page);
		const draggable = await page
			.locator('[draggable="true"], [role="tab"][ondragstart]')
			.count();
		expect(draggable).toBe(0);
	});
});

// docs/design/design-system.md, section 5.3: a selected row has the selection wash and weight 500, and in a list where several
// can be selected a check as well; the row in view has the wash and weight 500 and says "in view", which tells the two apart.
// Nothing is drawn on a row's edges: a change shows as the mark before the name (an agent's only) and a word after it.
for (const { name } of themes) {
	test.describe(`selected and in-view rows (${name})`, () => {
		test("selected, in view and both differ in what is drawn, and their words reach 4.5:1 on the wash", async ({
			page,
		}) => {
			await openGallery(page);
			const rows = section(page, name, "List row");
			const read = (list: string) =>
				rows
					.getByRole("listbox", { name: list, exact: true })
					.getByRole("option")
					.first()
					.evaluate((el) => {
						const s = getComputedStyle(el);
						const words = el.querySelector('[data-slot="in-view"]');
						const layers: string[] = [];
						for (let e = el.parentElement; e; e = e.parentElement) {
							const c = getComputedStyle(e).backgroundColor;
							if (c !== "rgba(0, 0, 0, 0)") layers.push(c);
						}
						return {
							ground: s.backgroundColor,
							colour: s.color,
							weight: s.fontWeight,
							selected: el.getAttribute("aria-selected"),
							current: el.getAttribute("aria-current"),
							edges: (["::before", "::after"] as const).map(
								(p) => getComputedStyle(el, p).content,
							),
							checks: el.querySelectorAll('[data-slot="row-check"]').length,
							words: words
								? {
										text: words.textContent,
										colour: getComputedStyle(words).color,
										size: Number.parseFloat(getComputedStyle(words).fontSize),
										weight: getComputedStyle(words).fontWeight,
									}
								: null,
							card: layers,
						};
					});
			const tokens = await panel(page, name).evaluate((el) => {
				const s = getComputedStyle(el);
				return {
					wash: s.getPropertyValue("--select-wash").trim(),
					quiet: s.getPropertyValue("--quiet").trim(),
				};
			});
			const same = (a: string, b: string) =>
				parseColour(a).rgb.join() === parseColour(b).rgb.join();

			const neither = await read("Neither selected nor in view");
			expect(neither.words).toBeNull();
			expect(neither.ground).toBe("rgba(0, 0, 0, 0)");
			expect(neither.weight).toBe("400");
			expect([neither.selected, neither.current]).toEqual(["false", null]);
			const selected = await read("Selected only");
			expect(selected.words).toBeNull();
			expect([selected.selected, selected.current]).toEqual(["true", null]);
			const inView = await read("In view only");
			expect([inView.selected, inView.current]).toEqual(["false", "true"]);
			const both = await read("Selected and in view");
			expect([both.selected, both.current]).toEqual(["true", "true"]);

			for (const row of [selected, inView, both]) {
				expect(same(row.ground, tokens.wash)).toBe(true);
				expect(row.weight).toBe("500");
				expect(
					ratio(row.colour, [row.ground, ...row.card]),
				).toBeGreaterThanOrEqual(4.5);
			}
			for (const row of [inView, both]) {
				expect(row.words?.text).toBe("in view");
				expect(row.words?.size).toBe(12);
				expect(row.words?.weight).toBe("400");
				expect(same(row.words?.colour ?? "", tokens.quiet)).toBe(true);
				expect(
					ratio(row.words?.colour ?? "", [tokens.wash, ...row.card]),
					"the words on the wash",
				).toBeGreaterThanOrEqual(4.5);
			}
			for (const row of [neither, selected, inView, both]) {
				expect(row.edges).toEqual(["none", "none"]);
				// One row at a time can be selected here: no check.
				expect(row.checks).toBe(0);
			}
		});

		test("where several rows can be selected, a selected one has a check, and its place is kept in the others", async ({
			page,
		}) => {
			await openGallery(page);
			const list = section(page, name, "List row")
				.locator('[role="listbox"][aria-multiselectable="true"]')
				.first();
			const checks = await list.getByRole("option").evaluateAll((els) =>
				els.map((el) => {
					const check = el.querySelector('[data-slot="row-check"]');
					return {
						selected: el.getAttribute("aria-selected") === "true",
						shown: check
							? getComputedStyle(check).visibility === "visible"
							: null,
						left:
							(check?.getBoundingClientRect().left ?? 0) -
							el.getBoundingClientRect().left,
					};
				}),
			);
			expect(checks.some((row) => row.selected)).toBe(true);
			expect(checks.some((row) => !row.selected)).toBe(true);
			for (const row of checks) expect(row.shown).toBe(row.selected);
			expect(new Set(checks.map((row) => row.left)).size).toBe(1);
		});

		test("a change by an agent shows as the mark before the name and one quiet word after it; anyone else's as the word alone", async ({
			page,
		}) => {
			await openGallery(page);
			const list = section(page, name, "List row").getByRole("listbox", {
				name: "Explorer",
			});
			// No glyph at a row's end.
			await expect(list.locator('[data-slot="change-glyph"]')).toHaveCount(0);
			for (const [row, word, words, tip, shape] of [
				[
					"Figure-2",
					"changed",
					"Figure-2, changed by Agent 1, not yet viewed, version 4",
					"Changed by Agent 1 · not yet viewed",
					"glyph",
				],
				[
					"Figure-3",
					"new",
					"Figure-3, new, created by Agent 1, not yet viewed, version 1",
					"Created by Agent 1 · not yet viewed",
					"glyph",
				],
				[
					"notes.md",
					"changed",
					"notes.md, changed outside Studio, not yet viewed, version 2",
					"Changed outside Studio · not yet viewed",
					"none",
				],
			] as const) {
				const option = list.getByRole("option", {
					name: new RegExp(`^${row}`),
				});
				// The name begins with the visible words (the name, then the word), each fact once; the mark is a picture of
				// them: hidden from assistive technology, with the words as its tooltip.
				await expect(option).toHaveAccessibleName(words);
				const marks = option.locator('[data-slot="unseen-mark"]');
				await expect(option.locator('[data-slot="unseen-word"]')).toHaveText(
					word,
				);
				// A dot means unsaved edits and nothing else: a change by anyone but an agent has no mark, and the row says it by
				// its word alone.
				await expect(option.locator('[data-slot="unsaved-dot"]')).toHaveCount(
					0,
				);
				if (shape === "none") {
					await expect(marks).toHaveCount(0);
					await expect(option.locator("span.rounded-full")).toHaveCount(0);
				} else {
					await expect(marks).toHaveCount(1);
					await expect(marks).toHaveAttribute("aria-hidden", "true");
					await expect(marks).not.toHaveAttribute("aria-label");
					await expect(marks).toHaveAttribute("title", tip);
					await expect(marks).toHaveAttribute("data-shape", shape);
				}
				// The mark is the first thing in the row, before the name; the word follows the name, in the place and the style
				// of "in view"; and nothing is drawn after the meta.
				const where = await option.evaluate((el) => {
					const mark = el.querySelector(
						'[data-slot="unseen-mark"]',
					) as HTMLElement | null;
					const label = [...el.querySelectorAll("span")].find((s) =>
						s.classList.contains("truncate"),
					) as HTMLElement;
					const word = el.querySelector(
						'[data-slot="unseen-word"]',
					) as HTMLElement;
					const style = getComputedStyle(word);
					return {
						markBeforeName: mark
							? mark.getBoundingClientRect().right <=
								label.getBoundingClientRect().left
							: null,
						wordAfterName:
							word.getBoundingClientRect().left >=
							label.getBoundingClientRect().right,
						size: Number.parseFloat(style.fontSize),
						weight: style.fontWeight,
						after: getComputedStyle(el, "::after").content,
						glyphs: el.querySelectorAll("svg").length,
					};
				});
				expect(where.markBeforeName).toBe(shape === "none" ? null : true);
				expect(where.wordAfterName).toBe(true);
				expect([where.size, where.weight]).toEqual([12, "400"]);
				expect(where.after).toBe("none");
				// The kind's glyph, and the agent's sparkle where there is a mark.
				expect(where.glyphs).toBe(shape === "none" ? 1 : 2);
			}
		});

		test("a row is a rounded control 8 px inside its region's edges, and what stands in it keeps 16 px, its last word included", async ({
			page,
		}) => {
			await openGallery(page);
			for (const list of ["Explorer", "History", "Counts", "Selected only"]) {
				const rows = await section(page, name, "List row")
					.getByRole("listbox", { name: list, exact: true })
					.evaluate((el) => {
						const card = el.parentElement as HTMLElement;
						const from = card.getBoundingClientRect().left + card.clientLeft;
						const to = from + card.clientWidth;
						return [...el.querySelectorAll("[role=option]")].map((row) => {
							const r = row.getBoundingClientRect();
							const parts = [...row.children]
								.map((c) => c.getBoundingClientRect())
								.filter((b) => b.width > 0);
							return {
								edges: [r.left - from, to - r.right],
								corners: getComputedStyle(row).borderRadius,
								first: Math.min(...parts.map((b) => b.left)) - from,
								last: to - Math.max(...parts.map((b) => b.right)),
								// Whether something stands at the row's end; a short name alone ends where it ends.
								full: row.children.length > 2,
							};
						});
					});
				expect(rows.length).toBeGreaterThan(0);
				for (const row of rows) {
					expect(row.edges, list).toEqual([8, 8]);
					expect(row.corners, list).toBe("8px");
					expect(row.first, list).toBeCloseTo(16, 0);
					if (row.full) expect(row.last, list).toBeCloseTo(16, 0);
					else expect(row.last, list).toBeGreaterThanOrEqual(16);
				}
				if (list !== "Selected only")
					expect(
						rows.some((row) => row.full),
						list,
					).toBe(true);
			}
		});

		test("a strip with no tab, and one that failed, start their words where a tab's words start", async ({
			page,
		}) => {
			await openGallery(page);
			const starts = await page
				.locator("[data-slot=tab-strip]:visible")
				.evaluateAll((strips) =>
					strips.flatMap((strip) => {
						const words = strip.querySelector(
							'[data-slot="tab-strip-empty-message"], [role="alert"], [role="tab"]',
						);
						if (!words || strip.querySelector("[data-more-left]")) return [];
						const seen = words.matches("[role=tab]")
							? (words.firstElementChild ?? words)
							: words;
						return [
							[
								words.getAttribute("role") ?? "empty",
								Math.round(
									seen.getBoundingClientRect().left -
										strip.getBoundingClientRect().left,
								),
							],
						];
					}),
				);
			for (const what of ["empty", "tab"])
				expect(
					starts.some(([kind]) => kind === what),
					what,
				).toBe(true);
			expect(starts.filter(([, at]) => at !== 16)).toEqual([]);
		});

		test('a row that says it changed is past its first version: "changed" beside "v1" was read as edits not yet saved', async ({
			page,
		}) => {
			await openGallery(page);
			const rows = await section(page, name, "List row")
				.getByRole("listbox", { name: "Explorer" })
				.getByRole("option")
				.evaluateAll((els) =>
					els.map((el) => ({
						name: el.getAttribute("aria-label") ?? "",
						word:
							el.querySelector('[data-slot="unseen-word"]')?.textContent ?? "",
					})),
				);
			const changed = rows.filter((row) => row.word === "changed");
			expect(changed.length).toBeGreaterThan(0);
			for (const row of changed)
				expect(row.name, row.name).not.toMatch(/version 1$/);
			// What is new says it is: version 1.
			for (const row of rows.filter((r) => r.word === "new"))
				expect(row.name, row.name).toMatch(/version 1$/);
		});

		test("a row in view has no unseen mark and no such word, whatever the host passes; a tab keeps the mark alone", async ({
			page,
		}) => {
			await openGallery(page);
			const list = section(page, name, "List row").getByRole("listbox", {
				name: "Explorer",
			});
			const figure = list.getByRole("option", { name: /^Figure-2/ });
			await expect(figure.locator('[data-slot="unseen-mark"]')).toHaveCount(1);
			// Enter opens it: it is selected and in view, and being looked at, nothing on it is unseen.
			await figure.focus();
			await page.keyboard.press("Enter");
			await expect(figure).toHaveAccessibleName("Figure-2, in view, version 4");
			await expect(figure.locator('[data-slot="unseen-mark"]')).toHaveCount(0);
			await expect(figure.locator('[data-slot="unseen-word"]')).toHaveCount(0);
			await expect(figure.locator('[data-slot="in-view"]')).toHaveText(
				"in view",
			);
			// Another row's mark and word are untouched.
			await expect(
				list
					.getByRole("option", { name: /^Figure-3/ })
					.locator('[data-slot="unseen-word"]'),
			).toHaveText("new");

			// A tab has no room for a word: the mark alone, its name says it in full.
			const tabs = section(page, name, "Tab strip");
			await expect(tabs.locator('[data-slot="unseen-word"]')).toHaveCount(0);
			await expect(
				tabs.getByRole("tab", { name: /^Figure-2, opened by Agent 1/ }).first(),
			).toBeVisible();
		});

		test("a dot means unsaved edits and nothing else: a tab changed outside Studio shows nothing, and its name and tooltip say it", async ({
			page,
		}) => {
			await openGallery(page);
			const tabs = section(page, name, "Tab strip");
			// Every dot of the strip is the unsaved dot of a close button.
			const dots = await tabs.evaluate((el) =>
				[...el.querySelectorAll("span")]
					.filter((span) => {
						const box = span.getBoundingClientRect();
						return (
							box.width > 0 &&
							box.width <= 8 &&
							Math.abs(box.width - box.height) < 1 &&
							getComputedStyle(span).borderTopLeftRadius !== "0px" &&
							!span.querySelector("*")
						);
					})
					.map((span) => span.closest('[data-slot="unsaved-dot"]') !== null),
			);
			expect(dots.length).toBeGreaterThan(0);
			expect(dots.every(Boolean)).toBe(true);

			// notes.md was changed outside Studio and has not been looked at: no mark, and the name says it all.
			const outside = tabs.locator('[data-tab-id="t5"] [role="tab"]').first();
			await expect(outside).toHaveAccessibleName(
				"notes.md, changed outside Studio, not yet viewed",
			);
			await expect(outside.locator('[data-slot="unseen-mark"]')).toHaveCount(0);
			await expect(outside.locator("svg")).toHaveCount(1);
			// The pointer finds its words on the name.
			await expect(outside.locator("span.truncate")).toHaveAttribute(
				"title",
				"Changed outside Studio · not yet viewed",
			);
			// An agent's change keeps the sparkle (and its own tooltip), and the name has no second one.
			const agentTab = tabs
				.getByRole("tab", { name: /^Figure-2, opened by Agent 1/ })
				.first();
			await expect(agentTab.locator('[data-slot="unseen-mark"]')).toHaveCount(
				1,
			);
			await expect(agentTab.locator("span.truncate")).not.toHaveAttribute(
				"title",
				/.+/,
			);
		});

		test("the ring and the selected state differ by shape: an outline inside the edge, on the wash that stays", async ({
			page,
		}) => {
			await openGallery(page);
			const list = section(page, name, "List row").getByRole("listbox", {
				name: "Explorer",
			});
			const row = list.getByRole("option", { selected: true });
			const look = () =>
				row.evaluate((el) => {
					const s = getComputedStyle(el);
					return {
						outline: s.outlineStyle,
						width: s.outlineWidth,
						offset: s.outlineOffset,
						ground: s.backgroundColor,
						weight: s.fontWeight,
					};
				});
			const before = await look();
			expect(before.outline).toBe("none");
			await row.focus();
			await page.keyboard.press("ArrowDown");
			await page.keyboard.press("ArrowUp");
			expect(await look()).toEqual({
				outline: "solid",
				width: "2px",
				offset: "-2px",
				ground: before.ground,
				weight: "500",
			});
		});

		test("under forced colours a selected row has an outline inside its edge, a wider one with focus, and the words of a row in view stay", async ({
			page,
		}) => {
			await page.emulateMedia({ forcedColors: "active" });
			await openGallery(page);
			const rows = section(page, name, "List row");
			const outline = (list: string) =>
				rows
					.getByRole("listbox", { name: list, exact: true })
					.getByRole("option")
					.first()
					.evaluate((el) => {
						const s = getComputedStyle(el);
						// A system colour, not the token's: the colour the person chose for what is selected. System colours follow the panel's
						// colour scheme, so Highlight is read beside the row.
						const swatch = document.createElement("i");
						swatch.style.backgroundColor = "Highlight";
						el.parentElement?.append(swatch);
						const highlight = getComputedStyle(swatch).backgroundColor;
						swatch.remove();
						return {
							style: s.outlineStyle,
							width: Number.parseFloat(s.outlineWidth),
							offset: Number.parseFloat(s.outlineOffset),
							highlight: s.outlineColor === highlight,
						};
					});
			for (const list of [
				"Selected only",
				"In view only",
				"Selected and in view",
			])
				expect(await outline(list), list).toEqual({
					style: "solid",
					width: 2,
					offset: -2,
					highlight: true,
				});
			// Focus is told apart from selection by the width: a row that is both shows both.
			await rows
				.getByRole("listbox", { name: "Selected only", exact: true })
				.getByRole("option")
				.focus();
			await page.keyboard.press("Home");
			expect((await outline("Selected only")).width).toBe(4);
			await expect(
				rows
					.getByRole("listbox", { name: "In view only", exact: true })
					.locator('[data-slot="in-view"]'),
			).toBeVisible();
		});

		test("the line that says whether an action can be undone is drawn in --chalk, whichever it says", async ({
			page,
		}) => {
			await openGallery(page);
			const where = section(page, name, "Confirm dialog");
			const tokens = await panel(page, name).evaluate((el) => {
				const s = getComputedStyle(el);
				return { chalk: s.getPropertyValue("--chalk").trim() };
			});
			const lines = await where
				.locator('[data-slot="confirm-undo"]')
				.evaluateAll((els) =>
					els.map((el) => {
						const s = getComputedStyle(el);
						return {
							undoable: el.getAttribute("data-undoable"),
							colour: s.color,
							weight: s.fontWeight,
							text: el.textContent,
						};
					}),
				);
			// Remove and Restore (can be undone), Stop, Unsaved tab, Working, Failed (cannot), a long name (can be undone).
			expect(lines.map((l) => l.undoable)).toEqual([
				"true",
				"true",
				"false",
				"false",
				"false",
				"false",
				"true",
			]);
			for (const line of lines) {
				expect(line.weight, line.text ?? "").toBe("400");
				expect(parseColour(line.colour).rgb.join(), line.text ?? "").toBe(
					parseColour(tokens.chalk).rgb.join(),
				);
			}
		});

		test("a dialog states both outcomes, the acting button is never the filled accent, and the object is a row and not a field", async ({
			page,
		}) => {
			await openGallery(page);
			const where = section(page, name, "Confirm dialog");
			const faces = where.locator('[data-slot="confirm-dialog"]');
			const tokens = await panel(page, name).evaluate((el) => {
				const s = getComputedStyle(el);
				return {
					danger: s.getPropertyValue("--danger").trim(),
					accent: s.getPropertyValue("--accent").trim(),
				};
			});
			const read = (index: number) =>
				faces.nth(index).evaluate((el) => {
					const buttons = [...el.querySelectorAll("button")];
					const style = (b: Element) => getComputedStyle(b);
					const subject = el.querySelector('[data-slot="confirm-subject"]');
					const sub = subject ? getComputedStyle(subject) : null;
					return {
						title: el.querySelector("h2")?.textContent,
						act: el.querySelector('[data-slot="confirm-act"]')?.textContent,
						safe: el.querySelector('[data-slot="confirm-safe"]')?.textContent,
						buttons: buttons.map((b) => b.textContent),
						acting: {
							background: style(buttons[1]).backgroundColor,
							fill: style(buttons[1]).getPropertyValue("--fill").trim(),
							ring: style(buttons[1]).boxShadow,
							words: style(buttons[1]).color,
						},
						subject: sub && {
							background: sub.backgroundColor,
							top: sub.borderTopWidth,
							bottom: sub.borderBottomWidth,
							left: sub.borderLeftWidth,
							radius: sub.borderTopLeftRadius,
							icon: subject?.querySelectorAll("svg").length,
						},
					};
				});
			const remove = await read(0);
			const restore = await read(1);
			const stop = await read(2);
			const rgb = (c: string) => parseColour(c).rgb.join();

			// The examples are true to the documents.
			expect(remove.title).toBe("Remove notes.md from this project?");
			expect(remove.buttons).toEqual(["Keep it", "Remove"]);
			// The default removal of ADR 0003 archives and deletes no file; the readers were right to distrust a plain button beside "its
			// file is deleted".
			expect(remove.act).toContain(
				"notes.md leaves the project. Its file stays in the project folder.",
			);
			expect(remove.act).toContain("You can bring notes.md back from History.");
			expect(remove.act).not.toMatch(/deleted/);
			expect(restore.title).toBe("Restore Figure-2 to version 2?");
			expect(restore.buttons).toEqual([
				"Keep version 3",
				"Restore as version 4",
			]);
			expect(restore.act).toContain(
				"A copy of version 2 becomes version 4, the newest.",
			);
			expect(restore.act).toContain(
				"Version 3, which Agent 1 made, stays in History.",
			);
			expect(stop.buttons).toEqual(["Keep running", "Stop job"]);
			expect(stop.act).toContain(
				"This cannot be undone: a stopped job cannot be resumed. To run it again, start a new job.",
			);
			expect(stop.act).not.toContain("Start a new one");

			// Both outcomes: what the safe choice does is written under its own name.
			expect(remove.safe).toContain("Keep it");
			expect(remove.safe).toContain("Nothing changes.");
			expect(restore.safe).toContain("Version 3 stays the newest.");
			expect(stop.safe).toContain("The job keeps running.");

			// An action that can be undone is an ordinary button, a fill without an edge; one that cannot has a ring and words in the
			// danger tone, and no fill. Never the accent fill.
			for (const f of [remove, restore, stop])
				expect(rgb(f.acting.background)).not.toBe(rgb(tokens.accent));
			for (const f of [remove, restore]) {
				expect(rgb(f.acting.background)).toBe(rgb(f.acting.fill));
				expect(f.acting.ring).toBe("none");
			}
			expect(parseColour(stop.acting.background).alpha).toBe(0);
			expect(rgb(stop.acting.words)).toBe(rgb(tokens.danger));
			const ring = /((?:rgb|color)[^)]*\)) 0px 0px 0px 1px inset/.exec(
				stop.acting.ring,
			);
			expect(rgb(ring?.[1] ?? "#000")).toBe(rgb(tokens.danger));

			// The object is a row: its kind's icon and its name, hairlines above and below, and no well, no box, no corners.
			for (const f of [remove, restore, stop]) {
				expect(f.subject?.icon).toBe(1);
				expect(f.subject?.background).toBe("rgba(0, 0, 0, 0)");
				expect([f.subject?.top, f.subject?.bottom]).toEqual(["1px", "1px"]);
				expect(f.subject?.left).toBe("0px");
				expect(f.subject?.radius).toBe("0px");
			}
		});

		test("a tab with unsaved edits is the one dialog with a third action: ordinary, between the other two", async ({
			page,
		}) => {
			await openGallery(page);
			const face = section(page, name, "Confirm dialog")
				.locator('[data-slot="confirm-dialog"]')
				.nth(3);
			await expect(face.getByRole("heading")).toHaveText(
				"Close RNA-001 with unsaved changes?",
			);
			await expect(face).toContainText(
				"RNA-001 has edits you have not saved. Closing without saving loses them.",
			);
			// That it cannot be undone is said once.
			expect(
				((await face.textContent()) ?? "").match(/cannot be undone/g),
			).toHaveLength(1);
			await expect(face.getByRole("button")).toHaveText([
				"Keep editing",
				"Save and close",
				"Close without saving",
			]);
			const looks = await face.getByRole("button").evaluateAll((els) =>
				els.map((el) => ({
					ring: getComputedStyle(el).boxShadow,
					fill: getComputedStyle(el).backgroundColor,
					colour: getComputedStyle(el).color,
				})),
			);
			// The third action looks like the safe choice (an ordinary button); only the acting one has the danger ring.
			expect(looks[1]).toEqual(looks[0]);
			expect(looks[2].ring).not.toBe(looks[0].ring);
		});

		test("the name of what is acted on wraps and is never cut with an ellipsis", async ({
			page,
		}) => {
			await openGallery(page);
			const face = section(page, name, "Confirm dialog")
				.locator('[data-slot="confirm-dialog"]')
				.nth(6);
			// File names often have no hyphen or space: this one has nothing to break at but its letters, so only
			// `overflow-wrap: anywhere` keeps it inside the dialog.
			const long =
				"rfam_pilot_umap_embedding_all_samples_final_review_copy_for_the_whole_group.csv";
			const subject = face.locator('[data-slot="confirm-subject"]');
			await expect(subject).toContainText(long);
			const read = await subject.evaluate((el) => {
				const label = el.querySelector("span") as HTMLElement;
				const s = getComputedStyle(label);
				const line = Number.parseFloat(s.lineHeight);
				return {
					overflow: s.textOverflow,
					nowrap: s.whiteSpace === "nowrap",
					cut: label.scrollWidth > label.clientWidth + 1,
					lines: Math.round(label.getBoundingClientRect().height / line),
					insideDialog:
						label.getBoundingClientRect().right <=
						(
							el.closest('[data-slot="confirm-dialog"]') as HTMLElement
						).getBoundingClientRect().right,
					// The name is said in the title and in the lines about what happens too: none of them reaches past the dialog,
					// and the body does not scroll sideways to hold them.
					...(() => {
						const dialog = el.closest(
							'[data-slot="confirm-dialog"]',
						) as HTMLElement;
						const body = dialog.querySelector(
							'[data-slot="confirm-body"]',
						) as HTMLElement;
						const limit = dialog.getBoundingClientRect().right;
						const past = [...body.querySelectorAll("*")]
							.filter((e) => e.getBoundingClientRect().right > limit + 1)
							.map((e) => e.tagName.toLowerCase());
						return {
							past,
							sideways: body.scrollWidth > body.clientWidth,
						};
					})(),
				};
			});
			expect(read.overflow).not.toBe("ellipsis");
			expect(read.nowrap).toBe(false);
			expect(read.cut).toBe(false);
			expect(read.insideDialog).toBe(true);
			expect(read.past).toEqual([]);
			expect(read.sideways).toBe(false);
			// It needs more than one line at the dialog's width, so the test is of a name that had to wrap.
			expect(read.lines).toBeGreaterThan(1);
		});

		test("working keeps Close usable and says that what was asked for still happens; failed has Close and Try again and says where to look", async ({
			page,
		}) => {
			await openGallery(page);
			const faces = section(page, name, "Confirm dialog").locator(
				'[data-slot="confirm-dialog"]',
			);
			const working = faces.nth(4);
			await expect(
				working.getByRole("button", { name: "Close", exact: true }),
			).toBeVisible();
			await expect(
				working.getByRole("button", { name: "Close", exact: true }),
			).not.toHaveAttribute("aria-disabled", "true");
			await expect(
				working.getByRole("button", { name: "Stopping…" }),
			).toHaveAttribute("aria-disabled", "true");
			await expect(working.locator('[data-slot="confirm-busy"]')).toHaveText(
				"You can close this window. What you asked for still happens.",
			);
			// The safe choice's own line is not shown when "Keep running" is no longer the choice.
			await expect(working.locator('[data-slot="confirm-safe"]')).toHaveCount(
				0,
			);

			const failed = faces.nth(5);
			await expect(failed.getByRole("button")).toHaveText([
				"Close",
				"Try again",
			]);
			const alert = failed.getByRole("alert");
			await expect(alert).toContainText(
				"Studio did not hear back from Job 14.",
			);
			await expect(alert).toContainText("Its row in Jobs shows its state.");
			// An error is never told by colour alone: the warning glyph comes before it.
			await expect(alert.locator("svg")).toHaveCount(1);
			await expect(failed.locator('[data-slot="confirm-safe"]')).toHaveCount(0);
		});
	});
}

// docs/design/design-system.md, section 8: outlines, what is selected, the unseen mark, the unsaved dot and the two-tone
// selection survive forced colours. Forced colours drops backgrounds and shadows, so each of these is drawn with a system colour
// there. The probe reads the same marks as in the normal themes and holds them to the same limits.
for (const { name } of themes) {
	test.describe(`forced colours (${name})`, () => {
		test("the unseen marks, the unsaved dot and every selection are still drawn, in every section", async ({
			page,
		}) => {
			await page.emulateMedia({ forcedColors: "active" });
			await openGallery(page);
			for (const title of sections) {
				const probes = await probe(section(page, name, title));
				expect(failures(probes), title).toEqual([]);
				// Nothing that is selected has lost its sign.
				expect(
					probes.graphics.filter((g) => g.what.includes("(not drawn)")),
					title,
				).toEqual([]);
			}
			const all = await probe(panel(page, name));
			const count = (what: RegExp) =>
				all.graphics.filter((g) => what.test(g.what)).length;
			expect(count(/unseen-mark/)).toBeGreaterThanOrEqual(4);
			// The selected rows, the front tab of each strip, and the glyph of the chip that follows.
			expect(count(/^selection of list-row/)).toBeGreaterThanOrEqual(3);
			expect(count(/^selection of div/)).toBeGreaterThanOrEqual(2);
			expect(
				count(/^glyph in ref-chip-main "Current selection/),
			).toBeGreaterThanOrEqual(1);
			// The unsaved dot on a tab's close button.
			expect(count(/^span ""/)).toBeGreaterThanOrEqual(1);
			// The list button of a strip whose unseen tabs are out of sight draws the number and the chevron, and no mark: its name
			// says three are not yet viewed, and the entries of its menu carry their own marks.
			const listButton = await probe(
				section(page, name, "Tab strip").getByRole("button", {
					name: /^All 10 tabs, 3 not yet viewed/,
				}),
			);
			expect(listButton.graphics.some((g) => /unseen-mark/.test(g.what))).toBe(
				false,
			);
			// The chevron is drawn.
			expect(listButton.graphics.some((g) => /^glyph/.test(g.what))).toBe(true);
		});

		test("the unseen mark is the sparkle for an agent, and the shape stays under forced colours; anyone else's change has no mark", async ({
			page,
		}) => {
			await page.emulateMedia({ forcedColors: "active" });
			await openGallery(page);
			const marks = section(page, name, "Marks").locator(
				'[data-slot="unseen-mark"]',
			);
			// An agent's session and a change a session's runtime reported are sparkles; every other actor has no mark at all: a dot
			// means unsaved edits and nothing else.
			const shapes = await marks.evaluateAll((els) =>
				els.map((el) => ({
					label: el.getAttribute("aria-label"),
					shape: el.getAttribute("data-shape"),
					glyphFilled: el.querySelector("svg")
						? getComputedStyle(el.querySelector("svg") as SVGElement).fill
						: null,
					colour: el.querySelector("svg")
						? getComputedStyle(el.querySelector("svg") as SVGElement).color
						: getComputedStyle(el).backgroundColor,
				})),
			);
			const by = (label: string) => {
				const found = shapes.find((m) => m.label === label);
				if (!found) throw new Error(`no mark "${label}"`);
				return found;
			};
			expect(by("changed by Agent 1, not yet viewed").shape).toBe("glyph");
			expect(by("created by Agent 1, not yet viewed").shape).toBe("glyph");
			expect(by("opened by Agent 1, not yet viewed").shape).toBe("glyph");
			expect(by("changed, reported by Agent 1, not yet viewed").shape).toBe(
				"glyph",
			);
			expect(shapes.map((m) => m.shape)).toEqual(Array(4).fill("glyph"));
			expect(shapes).toHaveLength(4);
			expect(
				await section(page, name, "Marks")
					.locator('[data-slot="unseen-mark"][data-shape="dot"]')
					.count(),
			).toBe(0);
			// Under forced colours every one of them takes the system's text colour.
			const canvasText = await page.evaluate(() => {
				const probe = document.createElement("span");
				probe.style.color = "CanvasText";
				document.body.append(probe);
				const colour = getComputedStyle(probe).color;
				probe.remove();
				return colour;
			});
			for (const mark of shapes)
				expect(mark.colour, mark.label ?? "").toBe(canvasText);
		});

		test("an unavailable menu item and a button that is working take the system's disabled colour", async ({
			page,
		}) => {
			await page.emulateMedia({ forcedColors: "active" });
			await openGallery(page);
			// System colours follow the colour scheme of where they are read: beside the element that should have them.
			const grayText = (el: Element) => {
				const probe = document.createElement("i");
				probe.style.color = "GrayText";
				probe.style.borderTop = "1px solid GrayText";
				el.append(probe);
				const s = getComputedStyle(probe);
				const out = { text: s.color, border: s.borderTopColor };
				probe.remove();
				return out;
			};
			await section(page, name, "Menu")
				.getByRole("button", { name: "Dataset actions" })
				.click();
			const item = overlay(page, name).getByRole("menuitem", {
				name: /^Export/,
			});
			await expect(item).toHaveAttribute("aria-disabled", "true");
			const unavailable = await item.evaluate((el, fn) => {
				const gray = new Function(`return (${fn})`)()(el);
				return { colour: getComputedStyle(el).color, gray: gray.text };
			}, grayText.toString());
			expect(unavailable.colour).toBe(unavailable.gray);
			await page.keyboard.press("Escape");

			// "Working": the acting button does nothing now, and its words and its border are the disabled colour.
			const working = section(page, name, "Confirm dialog")
				.locator('[data-slot="confirm-dialog"]')
				.nth(4)
				.getByRole("button", { name: "Stopping…" });
			await expect(working).toHaveAttribute("aria-disabled", "true");
			const busy = await working.evaluate((el, fn) => {
				const gray = new Function(`return (${fn})`)()(el);
				const s = getComputedStyle(el);
				return {
					colour: s.color,
					border: s.borderTopColor,
					gray: gray.text,
					grayBorder: gray.border,
				};
			}, grayText.toString());
			expect(busy.colour).toBe(busy.gray);
			expect(busy.border).toBe(busy.grayBorder);
		});

		test("a checked menu item, a dialog's action and a loading placeholder keep their shape", async ({
			page,
		}) => {
			await page.emulateMedia({ forcedColors: "active" });
			await openGallery(page);
			await section(page, name, "Menu")
				.getByRole("button", { name: "Dataset actions" })
				.click();
			await expect(
				page.getByRole("menu", { name: "Dataset actions" }),
			).toBeVisible();
			const menu = await probe(overlay(page, name));
			expect(failures(menu)).toEqual([]);
			// The check glyph is drawn in the system's text colour, and there is no bar.
			expect(
				menu.graphics.filter((g) =>
					/^selection of div "Wrap long lines"/.test(g.what),
				),
			).toHaveLength(0);
			expect(
				menu.graphics.filter((g) =>
					/^glyph in .*"Wrap long lines"/.test(g.what),
				),
			).toHaveLength(1);
			const check = await overlay(page, name)
				.getByRole("menuitemcheckbox", { name: "Wrap long lines" })
				.locator("svg")
				.evaluate((el) => getComputedStyle(el).color);
			const canvasText = await page.evaluate(() => {
				const probe = document.createElement("i");
				probe.style.color = "CanvasText";
				document.body.append(probe);
				const c = getComputedStyle(probe).color;
				probe.remove();
				return c;
			});
			expect(check).toBe(canvasText);
			await page.keyboard.press("Escape");
			await expect(page.getByRole("menu")).toHaveCount(0);

			// The dialog's action has a border, because its fill is dropped.
			const buttons = await section(page, name, "Confirm dialog")
				.locator('[data-slot="confirm-dialog"] button')
				.evaluateAll((els) =>
					els.map((el) =>
						Number.parseFloat(getComputedStyle(el).borderTopWidth),
					),
				);
			expect(buttons.length).toBeGreaterThan(6);
			expect(buttons.every((w) => w >= 1)).toBe(true);

			// A placeholder is not drawn as boxes, dashed or filled: the word "Loading…" in the system's text colour stands for it.
			await page.waitForTimeout(500);
			const boxes = await panel(page, name)
				.locator(".animate-pulse")
				.evaluateAll((els) =>
					els.map((el) => ({
						display: getComputedStyle(el).display,
						visibility: getComputedStyle(el).visibility,
						border: Number.parseFloat(getComputedStyle(el).borderTopWidth),
					})),
				);
			expect(boxes.length).toBeGreaterThan(4);
			// Not drawn: a box that keeps its room (a list's, a reference's) is invisible, one that has none is not there.
			for (const box of boxes) {
				expect(box.display === "none" || box.visibility === "hidden").toBe(
					true,
				);
				expect(box.border).toBe(0);
			}
			// The word takes the text colour, CanvasText; the operator saw GrayText in a colour that read as a link. System
			// colours follow the colour scheme of where they are read, so each is read beside its word.
			const words = await panel(page, name)
				.locator('[data-slot="loading-word"]')
				.evaluateAll((els) =>
					els.map((el) => {
						const probe = document.createElement("i");
						probe.style.color = "CanvasText";
						el.append(probe);
						const text = getComputedStyle(probe).color;
						probe.remove();
						return {
							text: el.textContent,
							colour: getComputedStyle(el).color,
							canvasText: text,
							display: getComputedStyle(el).display,
						};
					}),
				);
			// A tab strip, a menu's list, a list, a peek and a reference each have one.
			expect(words.length).toBeGreaterThanOrEqual(4);
			for (const word of words) {
				expect(word.text).toBe("Loading…");
				expect(word.display).not.toBe("none");
				expect(word.colour).toBe(word.canvasText);
			}
		});
	});
}

// A loading placeholder in the dark theme is at least as distinct from its ground as in the light one (two readers said it almost
// vanishes, and in a line of text it read as a missing word). Compared at full opacity: the pulse only dims it from there.
test("a loading placeholder is as distinct from its ground in the dark theme as in the light one", async ({
	page,
}) => {
	await openGallery(page);
	await page.waitForTimeout(500);
	const read = (theme: (typeof themes)[number]["name"]) =>
		panel(page, theme)
			.locator(".animate-pulse")
			.evaluateAll((els) =>
				els.map((el) => {
					const layers: string[] = [];
					for (let e = el.parentElement; e; e = e.parentElement) {
						const c = getComputedStyle(e).backgroundColor;
						if (c !== "rgba(0, 0, 0, 0)") layers.push(c);
					}
					return {
						colour: getComputedStyle(el).backgroundColor,
						layers,
					};
				}),
			);
	const dark = await read("Dark theme");
	const light = await read("Light theme");
	expect(dark.length).toBeGreaterThan(4);
	expect(dark.length).toBe(light.length);
	dark.forEach((d, i) => {
		const dr = ratio(d.colour, d.layers);
		const lr = ratio(light[i].colour, light[i].layers);
		expect(
			dr,
			`placeholder ${i}: dark ${dr.toFixed(2)}, light ${lr.toFixed(2)}`,
		).toBeGreaterThanOrEqual(lr);
		expect(dr, `placeholder ${i} in the dark theme`).toBeGreaterThanOrEqual(
			1.25,
		);
	});
});

// docs/design/design-system.md, section 6: a reference chip writes its state in plain words. One the agent can still read as
// pinned is quiet and dashed ("older · v2, now v4", "removed · v2 kept"); one it cannot read is a warning, in the warning tone
// and with the warning glyph ("v2 not kept", "file not found", "not found in this project"); the peek says in one sentence what
// that means and which version the agent reads.
for (const { name } of themes) {
	test.describe(`reference chips in plain words (${name})`, () => {
		const states = [
			// words, unreadable (a warning), dashed
			["older · v2, now v4", false, true],
			["removed · v2 kept", false, true],
			["v2 not kept", true, false],
			["file not found", true, false],
			["not found in this project", true, false],
		] as const;

		test("the five states keep their words and their looks: quiet and dashed, or a warning with its glyph", async ({
			page,
		}) => {
			await openGallery(page);
			const chips = section(page, name, "Reference chips");
			const chipsText = await chips.textContent();
			// Nothing of the protocol's vocabulary reaches the screen.
			expect(chipsText).not.toMatch(/\b(stale|gone|unresolved|missing)\b/i);
			for (const [words, unreadable, dashed] of states) {
				const chip = chips
					.locator('[data-slot="ref-chip"]')
					.filter({ hasText: words })
					.first();
				await expect(chip, words).toBeVisible();
				const look = await chip.evaluate((el) => {
					const s = getComputedStyle(el);
					const em = el.querySelector("em") as HTMLElement;
					return {
						edge: s.outlineStyle,
						glyphs: el.querySelectorAll("em svg").length,
						wordsColour: getComputedStyle(em).color,
						edgeColour: s.outlineColor,
					};
				});
				expect(look.edge, words).toBe(dashed ? "dashed" : "solid");
				expect(look.glyphs, `${words}: the warning glyph`).toBe(
					unreadable ? 1 : 0,
				);
				// What the agent cannot read is drawn in the warning tone, never the danger one (nothing is destroyed: the operator could
				// not tell "the agent cannot read this" from "this deletes something"); what it can still read is quiet.
				const want = await panel(page, name).evaluate(
					(root, token) =>
						getComputedStyle(root).getPropertyValue(token).trim(),
					unreadable ? "--warning" : "--quiet",
				);
				expect(parseColour(look.wordsColour).rgb, words).toEqual(
					parseColour(want).rgb,
				);
				if (unreadable)
					expect(parseColour(look.edgeColour).rgb, words).toEqual(
						parseColour(want).rgb,
					);
			}
			// A chip that is current has no state words and no warning.
			const current = chips
				.locator('[data-slot="ref-chip"][data-state="current"]')
				.first();
			await expect(current.locator("em")).toHaveCount(0);
			await expect(current).toHaveCSS("outline-style", "none");
		});

		test("only a file that is not found offers to be looked for again; a reference that matches nothing has nothing to look for, and the tray says what the chips are", async ({
			page,
		}) => {
			await openGallery(page);
			const chips = section(page, name, "Reference chips");
			await expect(
				chips.getByRole("button", { name: "Look for notes.md again" }),
			).toHaveCount(1);
			await expect(
				chips.getByRole("button", { name: /^Look for RNA-009/ }),
			).toHaveCount(0);
			// The unresolved chip itself is still there, with its words and its warning.
			await expect(
				chips.getByRole("button", {
					name: /^RNA-009:1–20, not found in this project/,
				}),
			).toBeVisible();
			// The tray is for what goes with the message, and says so.
			await expect(
				chips.getByRole("heading", { name: "Attached to this message" }),
			).toBeVisible();
			await expect(
				chips.getByRole("heading", { name: "Context", exact: true }),
			).toHaveCount(0);
		});

		test("the peek of a reference that matches nothing shows no facts: no kind, version, path or last change over its sentence", async ({
			page,
		}) => {
			await openGallery(page);
			const chips = section(page, name, "Reference chips");
			const chip = chips
				.locator('[data-slot="ref-chip"]')
				.filter({ hasText: "not found in this project" })
				.first();
			await chip.locator('[data-slot="ref-chip-main"]').hover();
			const card = overlay(page, name).getByRole("tooltip");
			await expect(card).toBeVisible();
			await expect(card).toContainText(
				"RNA-009:1–20 is not in this project, so the agent cannot read it",
			);
			// The host passed a path and a last change; the component does not draw them for an unresolved reference.
			await expect(card.locator("dl")).toHaveCount(0);
			await expect(card).not.toContainText("row 1");
			await expect(card).not.toContainText("Last changed");
			await page.mouse.move(0, 0);
			// A reference that can be matched keeps its facts.
			await chips
				.locator('[data-slot="ref-chip"]')
				.filter({ hasText: "v2 not kept" })
				.first()
				.locator('[data-slot="ref-chip-main"]')
				.hover();
			await expect(card.locator("dl")).toHaveCount(1);
		});

		test("the facts on every peek card are true of what the card is about: no row on a figure, a file that has no preview, no facts for what matches nothing", async ({
			page,
		}) => {
			await openGallery(page);
			const cards = await section(page, name, "Peek card").evaluate((root) =>
				Object.fromEntries(
					[...root.querySelectorAll(".grid.min-w-0 > .text-xs")].map((l) => [
						l.textContent ?? "",
						{
							text: l.nextElementSibling?.textContent ?? "",
							preview: Boolean(
								l.nextElementSibling?.querySelector(
									'[data-slot="peek-preview"]',
								),
							),
						},
					]),
				),
			);
			const card = (label: RegExp) => {
				const found = Object.entries(cards).find(([k]) => label.test(k));
				if (!found) throw new Error(`no card ${label}`);
				return found[1];
			};
			// A figure has no row of a dataset to be a path of.
			for (const label of [
				/^Chip peek, older: a newer/,
				/^Chip peek, older: removed/,
				/^Chip peek, version not kept/,
			]) {
				const figure = card(label);
				expect(figure.text, String(label)).toContain("Artifact");
				expect(figure.text, String(label)).not.toContain("row 1");
				expect(figure.text, String(label)).not.toContain("Path");
			}
			// A file that is not there is a file, at its own path, and not a figure.
			const missing = card(/^Chip peek, file not found/);
			expect(missing.text).toMatch(/KindFilePathnotes\.md/);
			expect(missing.text).not.toContain("Figure-2");
			// A range that matches nothing has no kind, version, path or last change: nothing could make them true of it.
			const nothing = card(/^Chip peek, not found in this project/);
			expect(nothing.text).toContain("RNA-009:1–20 is not in this project");
			for (const word of ["Kind", "Version", "Path", "Last change", "Artifact"])
				expect(nothing.text, word).not.toContain(word);
			// The card with a preview is a record that has one; the one without is a file of a format Studio does not draw.
			expect(card(/^Ready, first lines/).preview).toBe(true);
			const plain = card(/^No preview/);
			expect(plain.preview).toBe(false);
			expect(plain.text).toMatch(/KindFile/);
			expect(plain.text).toContain("plate-reader-export.xlsx");
			expect(plain.text).not.toContain("row 1");
		});

		test("a chip and its peek show the same kind icon, and every peek says one sentence about the reference", async ({
			page,
		}) => {
			await openGallery(page);
			const chips = section(page, name, "Reference chips");
			const peeks: [RegExp, RegExp][] = [
				[
					/RNA-001:35–52/,
					/^Attached as a link, not a copy\. The agent reads version 3 through Studio/,
				],
				[
					/older · v2/,
					/^The agent reads version 2, the one you attached\. Version 4 is the newest\.$/,
				],
				[
					/removed · v2 kept/,
					/removed from the project after you attached it\. The agent reads version 2/,
				],
				// The host knows why a version was not kept, and says so; the component shows its sentence as it is.
				[
					/v2 not kept/,
					/^Version 2 was not kept: Studio copies a version into History only up to a size limit, and this file was over it\. The agent cannot read it\. Attach the current version, version 4\.$/,
				],
				[
					/file not found/,
					/Studio cannot find notes\.md in the project folder, so the agent cannot read it/,
				],
				[
					/not found in this project/,
					/RNA-009:1–20 is not in this project, so the agent cannot read it/,
				],
			];
			for (const [chipText, sentence] of peeks) {
				const chip = chips
					.locator('[data-slot="ref-chip"]')
					.filter({ hasText: chipText })
					.first();
				const main = chip.locator('[data-slot="ref-chip-main"]');
				await main.hover();
				const card = overlay(page, name).getByRole("tooltip");
				await expect(card, String(chipText)).toBeVisible();
				await expect(card.locator("p").last()).toHaveText(sentence);
				// The icon of the chip's kind and the icon in the peek's heading are the same glyph.
				const icons = [
					await main
						.locator("svg")
						.first()
						.evaluate((el) => el.getAttribute("class") ?? ""),
					await card
						.locator(`[data-slot="peek-title"] svg`)
						.evaluate((el) => el.getAttribute("class") ?? ""),
				].map((c) => c.split(/\s+/).find((n) => n.startsWith("lucide-")));
				expect(icons[0], String(chipText)).toBeTruthy();
				expect(icons[0], String(chipText)).toBe(icons[1]);
				await page.mouse.move(0, 0);
				await expect(card).toHaveCount(0);
			}
		});

		test("the dashed edge of a reference that is older is drawn in the outline colour and can be seen (3:1)", async ({
			page,
		}) => {
			await openGallery(page);
			const chips = section(page, name, "Reference chips");
			const seen = await probe(chips);
			const dashed = seen.graphics.filter((g) =>
				/^outline of ref-chip .*(older ·|removed ·)/.test(g.what),
			);
			// The two chips of the first row, and the one in a line of text that is older.
			expect(dashed.length).toBeGreaterThanOrEqual(2);
			for (const g of dashed)
				expect(ratio(g.fg, g.layers), g.what).toBeGreaterThanOrEqual(3);
			const border = await chips
				.locator('[data-slot="ref-chip"][data-state="stale"]')
				.first()
				.evaluate((el) => {
					const s = getComputedStyle(el);
					const probeEl = document.createElement("span");
					probeEl.style.borderTop = "1px solid var(--outline)";
					el.append(probeEl);
					const outline = getComputedStyle(probeEl).borderTopColor;
					probeEl.remove();
					return {
						style: s.outlineStyle,
						colour: s.outlineColor,
						outline,
					};
				});
			expect(border.style).toBe("dashed");
			expect(border.colour).toBe(border.outline);
		});

		test("an agent's mark has one form, with the record's ID, and ranges use one dash", async ({
			page,
		}) => {
			await openGallery(page);
			const chips = section(page, name, "Reference chips");
			// The name is the agent and then the record; the words on the chip say it in one clause.
			for (const [label, words] of [
				["Agent 1 marked RNA-001:35–52", "Agent 1 marked RNA-001:35–52"],
				[
					"Agent 2 (external) marked RNA-004:40–58",
					"Agent 2 (external) marked RNA-004:40–58",
				],
			]) {
				const chip = chips.getByRole("button", { name: label, exact: true });
				await expect(chip).toBeVisible();
				await expect(chip).toContainText(words);
			}
			// Every range on the page has an en dash, and no digit is joined to a digit with a hyphen.
			const text = await panel(page, name).textContent();
			expect(text).not.toMatch(/\d-\d/);
			// A base pair is two positions, not a stretch, and carries its word: "RNA-004 pair G3·C21" with a middle dot and an arc
			// between two points, never the link glyph and the en dash of a range, which a reader took for a hyperlinked region of
			// 19 nucleotides; and "3·21" beside "3–21" was read as the same thing twice over, so the mark beside it has other numbers.
			const pair = chips
				.locator('[data-slot="ref-chip"]')
				.filter({ hasText: "RNA-004 pair G3·C21" })
				.first();
			await expect(pair).toBeVisible();
			await expect(
				pair.getByRole("button", { name: "RNA-004 pair G3·C21", exact: true }),
			).toBeVisible();
			expect(text).not.toMatch(/RNA-004:3[·–]21/);
			expect(text).not.toContain("3–21");
			expect(
				await pair
					.locator("svg")
					.first()
					.evaluate((el) => el.getAttribute("class") ?? ""),
			).toMatch(/\blucide-spline\b/);
			// A tray chip of a mark can be removed.
			await expect(
				chips.getByRole("button", {
					name: "Remove Agent 1 marked RNA-001:35–52 from the message",
				}),
			).toBeVisible();
		});
	});
}

// docs/design/design-system.md, section 5.4: a check item shows a check while it is on and nothing while it is off, the reason an
// item is unavailable stands under its label in quieter words, the shortcut's hint is at least 12 px, and a tab's menu names
// its tab.
for (const { name } of themes) {
	test.describe(`menus (${name})`, () => {
		test("the reason stands under the label, the hint is 12 px or more, and a check item has a check or nothing", async ({
			page,
		}) => {
			await openGallery(page);
			await section(page, name, "Menu")
				.getByRole("button", { name: "Dataset actions" })
				.click();
			const menu = page.getByRole("menu", { name: "Dataset actions" });
			await expect(menu).toBeVisible();

			const read = await menu.evaluate((el) => {
				const px = (e: Element, p: string) =>
					Number.parseFloat(getComputedStyle(e).getPropertyValue(p));
				const item = (label: string) =>
					[...el.querySelectorAll('[role^="menuitem"]')].find((e) =>
						e.textContent?.includes(label),
					) as HTMLElement;
				const exportItem = item("Export");
				const reason = exportItem.querySelector('[data-slot="menu-reason"]');
				const label = exportItem.querySelector("span span");
				const reasonBox = reason?.getBoundingClientRect();
				const labelBox = label?.getBoundingClientRect();
				return {
					reasonText: reason?.textContent,
					below: reasonBox && labelBox && reasonBox.top >= labelBox.bottom - 1,
					sameColumn:
						reasonBox &&
						labelBox &&
						Math.abs(reasonBox.left - labelBox.left) < 1,
					reasonSize: reason ? px(reason, "font-size") : 0,
					hints: [...el.querySelectorAll("kbd")].map((k) => px(k, "font-size")),
					// A reason is never in the shortcut's column: no unavailable item carries a hint.
					hintOnUnavailable: exportItem.querySelector("kbd") !== null,
					checked: item("Wrap long lines").querySelectorAll("svg").length,
					unchecked: item("Show gridlines").querySelectorAll("svg").length,
					uncheckedPad: item("Show gridlines")
						.querySelector("span")
						?.getBoundingClientRect().width,
					checkedPad: item("Wrap long lines")
						.querySelector("span")
						?.getBoundingClientRect().width,
				};
			});
			expect(read.reasonText).toBe("Nothing selected");
			expect(read.below).toBe(true);
			expect(read.sameColumn).toBe(true);
			expect(read.reasonSize).toBeGreaterThanOrEqual(12);
			expect(read.hints.length).toBeGreaterThanOrEqual(2);
			for (const size of read.hints) expect(size).toBeGreaterThanOrEqual(12);
			expect(read.hintOnUnavailable).toBe(false);
			expect(read.checked).toBe(1);
			expect(read.unchecked).toBe(0);
			// Off: nothing in its place, but the place is kept, so that the labels line up.
			expect(read.uncheckedPad).toBe(read.checkedPad);
		});

		test("a tab's menu is headed with its tab's name and who opened it", async ({
			page,
		}) => {
			await openGallery(page);
			await section(page, name, "Tab strip")
				.getByRole("tab", { name: /Figure-2/ })
				.first()
				.click({ button: "right" });
			const menu = page.getByRole("menu", { name: "Figure-2, tab menu" });
			await expect(menu).toBeVisible();
			await expect(menu).toContainText("Figure-2 · opened by Agent 1");
		});
	});
}

// docs/design/design-system.md, sections 5.3, 5.4 and 8: the small things the first readers named. An error is never told by
// colour alone; a hyphen in a name is the natural one; the last change separates who and when; the peek's words for an
// error and for nothing to show are the ones the document gives; a placeholder is a word under forced colours; the
// agent's badge keeps its outline there.
for (const { name } of themes) {
	test.describe(`small things (${name})`, () => {
		test("a tab that carries the badge shows its name, the badge's words and its close button, and a long row stays in its column", async ({
			page,
		}) => {
			// Two things that came with the badge's words: a tab squeezed the name to "Ru…" and pushed the close button out, and a
			// row with its badge and version ran out of its column over the words next to it.
			for (const size of [
				{ width: 1280, height: 720 },
				{ width: 1440, height: 900 },
			]) {
				await page.setViewportSize(size);
				await openGallery(page);
				const tab = section(page, name, "Tab strip")
					.getByRole("tablist", { name: "Canvas tabs", exact: true })
					.getByRole("tab", { name: /^Run 7/ });
				const fit = await tab.evaluate((el) => {
					const box = el.closest("[data-tab-id]") as HTMLElement;
					const strip = box.parentElement as HTMLElement;
					const edge = box.getBoundingClientRect().right;
					const name = box.querySelector("span.truncate") as HTMLElement;
					const badge = box.querySelector(
						'[data-slot="highlight-badge"]',
					) as HTMLElement;
					const close = box.querySelector("button") as HTMLElement;
					return {
						nameCut: name.scrollWidth > name.clientWidth,
						badgeCut: badge.scrollWidth > badge.clientWidth,
						badgeRight: badge.getBoundingClientRect().right,
						closeRight: close.getBoundingClientRect().right,
						edge,
						stripEdge: strip.getBoundingClientRect().right,
					};
				});
				const where = JSON.stringify({ size, fit });
				expect(fit.nameCut, where).toBe(false);
				expect(fit.badgeCut, where).toBe(false);
				expect(fit.badgeRight, where).toBeLessThanOrEqual(fit.edge + 0.5);
				expect(fit.closeRight, where).toBeLessThanOrEqual(fit.edge + 0.5);

				// Every row of the list section stays inside its column of the section.
				const outside = await section(page, name, "List row")
					.locator('[role="option"]')
					.evaluateAll((rows) =>
						rows
							.map((row) => {
								const column = row.closest(
									".sm\\:grid-cols-2 > *",
								) as HTMLElement;
								return {
									row: row.getAttribute("aria-label"),
									over:
										row.getBoundingClientRect().right -
										column.getBoundingClientRect().right,
								};
							})
							.filter((r) => r.over > 0.5),
					);
				expect(outside, JSON.stringify(size)).toEqual([]);
			}
		});

		test("every error line has the warning glyph before its words", async ({
			page,
		}) => {
			await openGallery(page);
			await section(page, name, "Menu")
				.getByRole("button", { name: "Menu that failed" })
				.click();
			await expect(
				page.getByRole("menu", { name: "Menu that failed" }),
			).toBeVisible();
			const alerts = await page.locator('[role="alert"]').evaluateAll((els) =>
				els.map((el) => ({
					text: el.textContent,
					glyphFirst:
						el.querySelector("svg") !== null &&
						// The glyph comes before the first word in the document's order.
						(el
							.querySelector("svg")
							?.compareDocumentPosition(el.querySelector("span") ?? el) ?? 0) &
							Node.DOCUMENT_POSITION_FOLLOWING
							? true
							: el.firstElementChild?.tagName.toLowerCase() === "svg",
				})),
			);
			// The list's, the tab strip's, the menu's and the dialog's error lines.
			expect(alerts.length).toBeGreaterThanOrEqual(4);
			for (const alert of alerts)
				expect(alert.glyphFirst, alert.text ?? "").toBe(true);
		});

		test("names and prose keep the natural hyphen: tabular figures are for columns, counts and timers", async ({
			page,
		}) => {
			await openGallery(page);
			const read = await panel(page, name).evaluate(async (el) => {
				await document.fonts.ready;
				const variant = (e: Element) => getComputedStyle(e).fontVariantNumeric;
				const width = (text: string, variantValue: string, from: Element) => {
					const s = document.createElement("span");
					const cs = getComputedStyle(from);
					s.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${cs.font};font-variant-numeric:${variantValue}`;
					s.textContent = text;
					el.append(s);
					const w = s.getBoundingClientRect().width;
					s.remove();
					return w;
				};
				const row = el.querySelector('[data-slot="list-row"]') as HTMLElement;
				const rowName = row.querySelector("span") as HTMLElement;
				const chip = el.querySelector(
					'[data-slot="ref-chip-main"]',
				) as HTMLElement;
				const meta = [
					...el.querySelectorAll('[data-slot="list-row"] span'),
				].find((e) => /^\d+ ?(min|h|d)/.test(e.textContent ?? ""));
				return {
					body: variant(document.body),
					row: variant(rowName),
					chip: variant(chip),
					meta: meta ? variant(meta) : "none",
					// The width of a name as drawn equals its width with natural figures, and tabular ones would be wider.
					drawn: rowName.getBoundingClientRect().width,
					natural: width(rowName.textContent ?? "", "normal", rowName),
					tabular: width(rowName.textContent ?? "", "tabular-nums", rowName),
					text: rowName.textContent,
				};
			});
			expect(read.body).toBe("normal");
			expect(read.row).toBe("normal");
			expect(read.chip).toBe("normal");
			// A name that has a hyphen or a digit is wider with tabular figures; the drawn one is not.
			if (/[-0-9]/.test(read.text ?? "")) {
				expect(read.tabular).toBeGreaterThan(read.natural);
				expect(Math.abs(read.drawn - read.natural)).toBeLessThan(1);
			}
			if (read.meta !== "none") expect(read.meta).toBe("tabular-nums");
		});

		test("the peek says who and when apart, and says what it has to say in the document's words", async ({
			page,
		}) => {
			await openGallery(page);
			const bodies = section(page, name, "Peek card").locator(
				'[data-slot="peek-card-body"]',
			);
			const lastChanges = await bodies.evaluateAll((els) =>
				els
					.map((el) => {
						const dt = [...el.querySelectorAll("dt")].find(
							(d) => d.textContent === "Last change",
						);
						return dt?.nextElementSibling?.textContent ?? null;
					})
					.filter((t): t is string => t !== null),
			);
			expect(lastChanges).toContain("Agent 1 · 2 min ago");
			expect(lastChanges).toContain("You · yesterday");
			expect(lastChanges).toContain("Outside Studio · today");
			for (const t of lastChanges) expect(t).toMatch(/ · /);
			const texts = await bodies.evaluateAll((els) =>
				els.map((el) => el.textContent ?? ""),
			);
			expect(
				texts.some((t) =>
					t.includes("No preview for this kind of file. Open it to see it."),
				),
			).toBe(true);
			expect(
				texts.some((t) =>
					t.includes("Studio could not load the preview in time."),
				),
			).toBe(true);
		});

		test("under forced colours the agent's badge keeps a border, and in the normal themes a placeholder has no word", async ({
			page,
		}) => {
			await openGallery(page);
			const badge = () =>
				section(page, name, "Marks")
					.locator('[data-slot="highlight-badge"]')
					.first()
					.evaluate((el) => getComputedStyle(el).borderTopWidth);
			expect(await badge()).toBe("0px");
			const word = await panel(page, name)
				.locator('[data-slot="loading-word"]')
				.evaluateAll((els) => els.map((el) => getComputedStyle(el).display));
			for (const display of word) expect(display).toBe("none");
			await page.emulateMedia({ forcedColors: "active" });
			expect(Number.parseFloat(await badge())).toBeGreaterThanOrEqual(1);
		});
	});
}
