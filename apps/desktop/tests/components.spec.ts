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

	test("no shipped screen uses the components, and the production bundle holds none of them", () => {
		const src = new URL("../src/", import.meta.url);
		const users = files(src).filter((file) => {
			if (file.includes("/design-system/")) return false;
			if (file.endsWith("/main.tsx")) return false;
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
				page.getByRole("dialog", { name: "Stop job 14?" }),
			).toBeVisible();
			probes = await probe(area);
			expect(probes.text.length).toBeGreaterThan(4);
			expect(failures(probes), "confirm dialog").toEqual([]);
		});

		test("the focus ring is 2 px in --ring with a 2 px gap, and reaches 3:1 on what it sits on", async ({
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
				section(page, name, "List row").getByRole("option", {
					name: /rfam-pilot\.csv/,
				}),
				section(page, name, "Confirm dialog").getByRole("button", {
					name: "Replace a version…",
				}),
			];
			for (const target of targets) {
				// A key press first, so that script focus is keyboard focus (`:focus-visible`), as it is for a person who tabs.
				await page.keyboard.press("Tab");
				await target.focus();
				const r = await ring(target);
				expect(r.style).toBe("solid");
				expect(r.width).toBe("2px");
				expect(r.offset).toBe("2px");
				expect(parseColour(r.colour).rgb).toEqual(parseColour(want).rgb);
				expect(
					ratio(r.colour, r.ground),
					`ring on ${await target.evaluate((el) => el.getAttribute("aria-label") ?? el.textContent)}`,
				).toBeGreaterThanOrEqual(3);
			}
		});
	});
}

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
				"changed by Agent · s1, not yet viewed",
				"changed by You, not yet viewed",
				"changed by Local tool · isd CLI, not yet viewed",
				"changed by Studio · job 14, not yet viewed",
				"changed outside Studio, not yet viewed",
				"changed, reported by Agent · s1, not yet viewed",
				"opened by Agent · s1, not yet viewed",
				"pointed out by Agent · s1",
				"pointed out by Agent · s2 (external)",
			])
				await expect(
					marks.getByRole("img", { name: label, exact: true }),
				).toHaveCount(1);
			await expect(
				marks.getByRole("img", { name: "changed by Agent · s1", exact: true }),
			).toHaveCount(2);

			// Tabs and rows read the name first, then who changed it.
			const tabs = section(page, name, "Tab strip");
			await expect(
				tabs
					.getByRole("tab", {
						name: "Figure-2 opened by Agent · s1, not yet viewed",
					})
					.first(),
			).toBeVisible();
			await expect(
				tabs
					.getByRole("button", { name: "Close RNA-001, unsaved changes" })
					.first(),
			).toBeAttached();
			await expect(
				section(page, name, "List row").getByRole("option", {
					name: "Figure-2 changed by Agent · s1, not yet viewed v4",
				}),
			).toBeVisible();

			// A reference that is not current says so in text, in its name.
			const chips = section(page, name, "Reference chips");
			for (const label of [
				"Figure-2 , stale · v2, now v4",
				"Figure-2 , stale · v2, now deleted",
				"Figure-2 , gone · v2 not kept",
				"notes.md , missing",
				"RNA-009:1–20 , unresolved",
			])
				await expect(
					chips.getByRole("button", { name: label }).first(),
				).toBeVisible();
			await expect(
				chips.getByRole("button", {
					name: /^Following the selection\. Selection · RNA-001:35–52/,
				}),
			).toBeVisible();
			await expect(
				chips.getByRole("button", {
					name: "Pin: keep this selection when the selection changes",
				}),
			).toHaveAttribute("aria-pressed", "false");
		});

		test(`targets are at least 24 px, and the minimum sizes are minimums (${name})`, async ({
			page,
		}) => {
			await openGallery(page);
			const small = await panel(page, name).evaluate((root) => {
				const out: string[] = [];
				for (const el of root.querySelectorAll(
					'button, [role="tab"], [role="option"]',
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
				};
			});
			expect(new Set(mins.strip)).toEqual(new Set(["36px"]));
			expect(new Set(mins.row)).toEqual(new Set(["28px"]));
			expect(
				[...new Set(mins.chip)].every((v) => Number.parseFloat(v) >= 24),
			).toBe(true);
			expect(new Set(mins.close)).toEqual(new Set(["24×24"]));
			expect(new Set(mins.control)).toEqual(new Set(["28px"]));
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

// docs/design/design-system.md, section 5.3: selected and current are different things and look different.
for (const { name } of themes) {
	test.describe(`selected and current rows (${name})`, () => {
		test("selected is the wash alone, current is the bar and weight 500 on the ordinary ground, both has both", async ({
			page,
		}) => {
			await openGallery(page);
			const rows = section(page, name, "List row");
			const read = (list: string) =>
				rows
					.getByRole("listbox", { name: list, exact: true })
					.getByRole("option")
					.evaluate((el) => {
						const s = getComputedStyle(el);
						return {
							ground: s.backgroundColor,
							shadow: s.boxShadow,
							weight: s.fontWeight,
							selected: el.getAttribute("aria-selected"),
							current: el.getAttribute("aria-current"),
						};
					});
			const wash = await panel(page, name).evaluate((el) =>
				getComputedStyle(el).getPropertyValue("--select-wash").trim(),
			);
			const select = await panel(page, name).evaluate((el) =>
				getComputedStyle(el).getPropertyValue("--select").trim(),
			);
			const clear = (c: string) => c === "rgba(0, 0, 0, 0)";
			// The bar is an inset shadow; computed styles write it "rgb(…) 2px 0px 0px 0px inset".
			const barColour = (shadow: string) =>
				/(rgba?\([^)]*\))[^,]*inset/.exec(shadow)?.[1];
			const hasBar = (shadow: string) => {
				const c = barColour(shadow);
				return (
					c !== undefined &&
					parseColour(c).rgb.join() === parseColour(select).rgb.join()
				);
			};

			const neither = await read("Neither selected nor current");
			expect(clear(neither.ground)).toBe(true);
			expect(hasBar(neither.shadow)).toBe(false);
			expect(neither.weight).toBe("400");
			expect([neither.selected, neither.current]).toEqual(["false", null]);

			const selected = await read("Selected only");
			expect(parseColour(selected.ground).rgb.join()).toBe(
				parseColour(wash).rgb.join(),
			);
			expect(/inset/.test(selected.shadow)).toBe(false);
			expect(selected.weight).toBe("400");
			expect([selected.selected, selected.current]).toEqual(["true", null]);

			const current = await read("Current only");
			expect(clear(current.ground)).toBe(true);
			expect(hasBar(current.shadow)).toBe(true);
			expect(current.weight).toBe("500");
			expect([current.selected, current.current]).toEqual(["false", "true"]);

			const both = await read("Selected and current");
			expect(parseColour(both.ground).rgb.join()).toBe(
				parseColour(wash).rgb.join(),
			);
			expect(hasBar(both.shadow)).toBe(true);
			expect(both.weight).toBe("500");
			expect([both.selected, both.current]).toEqual(["true", "true"]);
		});

		test("the line that says an action cannot be undone is drawn in --chalk; one that says it can stays quiet", async ({
			page,
		}) => {
			await openGallery(page);
			const where = section(page, name, "Confirm dialog");
			const tokens = await panel(page, name).evaluate((el) => {
				const s = getComputedStyle(el);
				return {
					chalk: s.getPropertyValue("--chalk").trim(),
					quiet: s.getPropertyValue("--quiet").trim(),
				};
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
			// Replace (can be undone), Remove, Stop, Working, Failed (cannot).
			expect(lines.map((l) => l.undoable)).toEqual([
				"true",
				"false",
				"false",
				"false",
				"false",
			]);
			for (const line of lines) {
				expect(line.weight, line.text ?? "").toBe("400");
				const want = line.undoable === "true" ? tokens.quiet : tokens.chalk;
				expect(parseColour(line.colour).rgb.join(), line.text ?? "").toBe(
					parseColour(want).rgb.join(),
				);
			}
		});
	});
}
