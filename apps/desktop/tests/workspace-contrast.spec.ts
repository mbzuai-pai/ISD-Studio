// The shell's icon buttons, pressed and not, in both themes: a glyph is a mark that carries meaning, so it needs 3:1 against
// what is behind it (docs/design/design-system.md, section 5), and a pressed button is told from one that is not by more than
// a colour: it has a ring inside its edge, and the ring needs 3:1 too. The unpressed toggles are drawn quieter (the quiet token); this is the
// test that they are still readable.
import { expect, type Page, test } from "@playwright/test";
import { ratio } from "./components-page";
import { DEV, MOD, openShell, settle, THEMES } from "./shell-page";

test.use({ baseURL: DEV });

type Mark = {
	/** What it is, and whether it is pressed. */
	what: string;
	pressed: boolean;
	glyph: string;
	/** The ring a pressed button draws inside its edge, if it draws one. */
	ring: string | null;
	/** The backgrounds behind it, nearest first. */
	layers: string[];
};

/** Every icon button the frame has: the toggles, the menu's and the close button of each region's first row, and the theme's. */
async function marks(page: Page): Promise<Mark[]> {
	return page.evaluate(() => {
		const clear = (c: string) =>
			c === "rgba(0, 0, 0, 0)" || c === "transparent";
		const layersOf = (el: Element | null) => {
			const out: string[] = [];
			for (; el; el = el.parentElement) {
				const c = getComputedStyle(el).backgroundColor;
				if (!clear(c)) out.push(c);
			}
			return out;
		};
		const found: Mark[] = [];
		const selector = [
			"[data-toggle]",
			"[data-slot=region-header] button[aria-label]",
			'[data-region] button[aria-label="Theme"]',
		].join(",");
		for (const el of document.querySelectorAll<HTMLElement>(selector)) {
			const svg = el.querySelector("svg");
			const r = el.getBoundingClientRect();
			if (!svg || r.width === 0) continue;
			const pressed = el.getAttribute("aria-pressed") === "true";
			const ring = /((?:rgb|color)[^)]*\)) 0px 0px 0px 1px inset/.exec(
				getComputedStyle(el).boxShadow,
			);
			found.push({
				what: `${el.getAttribute("aria-label")} (${pressed ? "pressed" : "not pressed"})`,
				pressed,
				glyph: getComputedStyle(svg).stroke,
				ring: ring?.[1] ?? null,
				layers: layersOf(el),
			});
		}
		return found;
	});
}

for (const theme of THEMES) {
	test.describe(`${theme} theme`, () => {
		test("every icon button's glyph, pressed or not, has 3:1 on its ground, and a pressed one has a ring of 3:1", async ({
			page,
		}, info) => {
			await openShell(page, { width: 1360, height: 860, theme });
			// Every region open and so every toggle pressed; then every one that can be closed, closed.
			await page.keyboard.press(`${MOD}+J`);
			await page.keyboard.press(`${MOD}+I`);
			await settle(page);
			const pressed = await marks(page);
			await page.keyboard.press(`${MOD}+B`);
			await page.keyboard.press(`${MOD}+Shift+A`);
			await page.keyboard.press(`${MOD}+J`);
			await page.keyboard.press(`${MOD}+I`);
			await settle(page);
			const unpressed = await marks(page);
			const all = [...pressed, ...unpressed];
			// Both states of each of the four toggles were measured, and the other icon buttons.
			const TOGGLES = [
				"Sidebar",
				"Terminal, Jobs, History",
				"Agent panel",
				"Inspector",
			];
			for (const name of TOGGLES)
				for (const state of ["pressed", "not pressed"])
					expect(
						all.some((m) => m.what === `${name} (${state})`),
						`${name} (${state})`,
					).toBe(true);
			for (const name of ["Sidebar menu", "Close inspector", "Theme"])
				expect(
					all.some((m) => m.what === `${name} (not pressed)`),
					name,
				).toBe(true);
			const lines: string[] = [];
			const low: string[] = [];
			for (const m of all) {
				const glyph = ratio(m.glyph, m.layers);
				lines.push(`${m.what}: glyph ${glyph.toFixed(2)}`);
				if (glyph < 3) low.push(`${m.what}: glyph ${glyph.toFixed(2)}:1`);
				if (!m.pressed) {
					expect(m.ring, `${m.what} has no ring`).toBeNull();
					continue;
				}
				expect(m.ring, `${m.what} has a ring`).not.toBeNull();
				const ring = ratio(m.ring ?? "", m.layers);
				lines.push(`${m.what}: ring ${ring.toFixed(2)}`);
				if (ring < 3) low.push(`${m.what}: ring ${ring.toFixed(2)}:1`);
			}
			info.annotations.push({
				type: "contrast",
				description: lines.join("; "),
			});
			expect(low).toEqual([]);
		});
	});
}
