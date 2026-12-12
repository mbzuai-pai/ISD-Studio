// The shell's icon buttons, pressed and not, in both themes: a glyph is a mark that carries meaning, so it needs 3:1 against
// what is behind it (docs/design/design-system.md, section 5), and a pressed button is told from one that is not by more than
// a colour: it has a bar, and the bar needs 3:1 too. The unpressed toggles are drawn quieter (the quiet token); this is the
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
	/** The bar a pressed button draws, if it draws one. */
	bar: string | null;
	/** The backgrounds behind it, nearest first. */
	layers: string[];
};

/** Every icon button the frame has: the toggles, the rail's buttons, and the menu button of each region's header. */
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
			'[data-region="rail"] button',
			'[data-region] button[aria-label$=" menu"]',
		].join(",");
		for (const el of document.querySelectorAll<HTMLElement>(selector)) {
			const svg = el.querySelector("svg");
			const r = el.getBoundingClientRect();
			if (!svg || r.width === 0) continue;
			const pressed = el.getAttribute("aria-pressed") === "true";
			const bar = (["::before", "::after"] as const)
				.map((p) => getComputedStyle(el, p))
				.find((s) => s.content !== "none");
			found.push({
				what: `${el.getAttribute("aria-label")} (${pressed ? "pressed" : "not pressed"})`,
				pressed,
				glyph: getComputedStyle(svg).stroke,
				bar: bar ? bar.backgroundColor : null,
				layers: layersOf(el),
			});
		}
		return found;
	});
}

for (const theme of THEMES) {
	test.describe(`${theme} theme`, () => {
		test("every icon button's glyph, pressed or not, has 3:1 on its ground, and a pressed one has a bar of 3:1", async ({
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
			// Both states of each of the four toggles were measured, and the rail and the headers' menus.
			for (const name of ["Sidebar", "Dock", "Agent panel", "Inspector"])
				for (const state of ["pressed", "not pressed"])
					expect(
						all.some((m) => m.what === `${name} (${state})`),
						`${name} (${state})`,
					).toBe(true);
			expect(all.some((m) => m.what.startsWith("Explorer (pressed)"))).toBe(
				true,
			);
			expect(all.some((m) => m.what.startsWith("Tools (not pressed)"))).toBe(
				true,
			);
			expect(all.some((m) => m.what === "Sidebar menu (not pressed)")).toBe(
				true,
			);
			const lines: string[] = [];
			const low: string[] = [];
			for (const m of all) {
				const glyph = ratio(m.glyph, m.layers);
				lines.push(`${m.what}: glyph ${glyph.toFixed(2)}`);
				if (glyph < 3) low.push(`${m.what}: glyph ${glyph.toFixed(2)}:1`);
				if (
					m.pressed &&
					m.what.match(/^(Sidebar|Dock|Agent panel|Inspector|Explorer) \(/)
				) {
					// A pressed toggle, or the rail's pressed view, has a bar and not only a colour.
					expect(m.bar, `${m.what} has a bar`).not.toBeNull();
					const bar = ratio(m.bar ?? "", m.layers);
					lines.push(`${m.what}: bar ${bar.toFixed(2)}`);
					if (bar < 3) low.push(`${m.what}: bar ${bar.toFixed(2)}:1`);
				}
				if (
					!m.pressed &&
					m.what.match(/^(Sidebar|Dock|Agent panel|Inspector|Tools) \(/)
				)
					expect(m.bar, `${m.what} has no bar`).toBeNull();
			}
			info.annotations.push({
				type: "contrast",
				description: lines.join("; "),
			});
			expect(low).toEqual([]);
		});
	});
}
