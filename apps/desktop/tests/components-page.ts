// What the component tests share: the development-only gallery at /?components (it is not in the production build, so
// these tests run against the bundle of such pages that playwright.config.ts serves), and the measuring of colour on the
// rendered page.
import { expect, type Locator, type Page } from "@playwright/test";
import {
	contrast,
	over,
	parseColour,
	type Rgb,
} from "../src/design-system/colour";

/** Where playwright.config.ts serves the development-only pages: the addresses must match the config's, which starts the servers and never reuses one. */
export const DEV = "http://127.0.0.1:5175";
/** And the development server, for what loads a module by itself. */
export const MODULES = "http://127.0.0.1:5176";

export const themes = [
	{ theme: "dark", name: "Dark theme" },
	{ theme: "light", name: "Light theme" },
] as const;
export type ThemeName = (typeof themes)[number]["name"];

export const sections = [
	"Marks",
	"Reference chips",
	"Peek card",
	"Tab strip",
	"Menu",
	"Confirm dialog",
	"List row",
	"Composer",
	"Context tray",
	"First-message notice",
	"Composer strip",
	"Turns",
	"Request card",
	"Conversation",
	"Permissions of a session",
] as const;

/** Load the gallery and wait until both panels have drawn. The first load of a fresh server can reload once. */
export async function openGallery(page: Page) {
	await page.goto("/?components");
	await expect(page.getByRole("heading", { name: "Components" })).toBeVisible({
		timeout: 30_000,
	});
	await expect(page.getByRole("region", { name: "Light theme" })).toBeVisible();
	// The panels draw their sections once their overlay container exists.
	await expect(
		page
			.getByRole("region", { name: "Light theme" })
			.getByRole("region", { name: "List row" }),
	).toBeVisible();
}

export const panel = (page: Page, name: ThemeName) =>
	page.getByRole("region", { name, exact: true });

export const section = (
	page: Page,
	name: ThemeName,
	title: (typeof sections)[number],
) => panel(page, name).getByRole("region", { name: title, exact: true });

/** The element that holds this theme's menus, peeks and dialogs. */
export const overlay = (page: Page, name: ThemeName) =>
	page.locator(`[data-overlay="${name === "Dark theme" ? "dark" : "light"}"]`);

export type Probe = {
	what: string;
	/** The foreground as the browser computed it. */
	fg: string;
	/** Background colours from the element up to the root, nearest first. */
	layers: string[];
	/** How much of it is there: the opacity of the element and of all that it stands in. */
	shown?: number;
	size?: number;
};

export type Probes = { text: Probe[]; graphics: Probe[] };

/**
 * Reads the colours of everything a person sees inside `root`: every piece of visible text, and every graphic that carries
 * meaning (a glyph, a dot, a selection, an outline). Runs in the page.
 */
export function probe(root: Locator): Promise<Probes> {
	return root.evaluate(async (rootElement) => {
		// What fades in is measured once it is there; a dot that pulses goes on for ever, and counts as it is at its fullest.
		const forEver = (animation: Animation) =>
			animation.effect?.getComputedTiming().endTime ===
			Number.POSITIVE_INFINITY;
		await Promise.allSettled(
			document
				.getAnimations()
				.filter((animation) => !forEver(animation))
				.map((animation) => animation.finished),
		);
		const clear = (c: string) =>
			c === "rgba(0, 0, 0, 0)" || c === "transparent";
		const layersOf = (el: Element | null) => {
			const out: string[] = [];
			for (let e = el; e; e = e.parentElement) {
				const c = getComputedStyle(e).backgroundColor;
				if (!clear(c)) out.push(c);
			}
			return out;
		};
		const shownOf = (el: Element | null) => {
			let all = 1;
			for (let e = el; e; e = e.parentElement)
				if (!e.getAnimations().some(forEver))
					all *= Number(getComputedStyle(e).opacity);
			return all;
		};
		const visible = (el: Element) => {
			const s = getComputedStyle(el);
			return (
				s.visibility !== "hidden" &&
				s.display !== "none" &&
				shownOf(el) !== 0 &&
				el.getClientRects().length > 0
			);
		};
		const name = (el: Element) =>
			`${el.getAttribute("data-slot") ?? el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 48)}"`;

		const text: {
			what: string;
			fg: string;
			layers: string[];
			shown: number;
			size: number;
		}[] = [];
		for (const el of rootElement.querySelectorAll("*")) {
			const own = [...el.childNodes].some(
				(n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim(),
			);
			// Visually hidden text (`sr-only`) is for assistive technology; everything else is read by eye.
			if (!own || !visible(el) || el.closest(".sr-only")) continue;
			const s = getComputedStyle(el);
			text.push({
				what: name(el),
				fg: s.color,
				layers: layersOf(el),
				shown: shownOf(el),
				size: Number.parseFloat(s.fontSize),
			});
		}

		const graphics: {
			what: string;
			fg: string;
			layers: string[];
			shown?: number;
		}[] = [];
		// Glyphs: Lucide draws them with `currentColor`.
		for (const el of rootElement.querySelectorAll("svg")) {
			if (!visible(el)) continue;
			graphics.push({
				what: `glyph in ${name(el.closest("[data-slot], button, [role]") ?? el)}`,
				fg: getComputedStyle(el).color,
				layers: layersOf(el.parentElement),
				shown: shownOf(el),
			});
		}
		// Dots and bars are drawn with their own background.
		for (const el of rootElement.querySelectorAll(
			'[data-slot="unsaved-dot"] > span',
		)) {
			if (!visible(el)) continue;
			graphics.push({
				what: name(el),
				fg: getComputedStyle(el).backgroundColor,
				layers: layersOf(el.parentElement),
			});
		}
		// What is selected or in front (a row, the front tab): the selection wash and weight 500. Forced colours take the wash away,
		// and an outline inside the part's own edge stands for it.
		const forced = matchMedia("(forced-colors: active)").matches;
		for (const el of rootElement.querySelectorAll(
			'[role="option"][aria-selected="true"], [data-selected]',
		)) {
			if (!visible(el)) continue;
			const s = getComputedStyle(el);
			const swatch = document.createElement("i");
			swatch.style.backgroundColor = "var(--select-wash)";
			el.append(swatch);
			const wash = getComputedStyle(swatch).backgroundColor;
			swatch.remove();
			const drawn = forced
				? s.outlineStyle === "solid" && Number.parseFloat(s.outlineWidth) >= 2
				: s.backgroundColor === wash && Number(s.fontWeight) >= 500;
			graphics.push({
				what: `selection of ${name(el)}${drawn ? "" : " (not drawn)"}`,
				fg: !drawn ? "rgba(0, 0, 0, 0)" : forced ? s.outlineColor : s.color,
				layers: layersOf(el),
			});
		}
		// Edges that carry a state: a chip whose version is older (dashed), one the agent cannot read, an error box. They are drawn
		// inside the part's own edge, on its fill.
		for (const el of rootElement.querySelectorAll(
			'[data-slot="ref-chip"]:is([data-state="stale"], [data-state="gone"], [data-state="missing"], [data-state="unresolved"]), [role="alert"]',
		)) {
			const s = getComputedStyle(el);
			if (!visible(el) || s.outlineStyle === "none") continue;
			graphics.push({
				what: `outline of ${name(el)}`,
				fg: s.outlineColor,
				layers: layersOf(el),
			});
		}
		return { text, graphics };
	});
}

/** The contrast of a colour over the stack of backgrounds a browser reported, nearest first. `shown`: how much of it is there. */
export function ratio(fg: string, layers: string[], shown = 1): number {
	let ground: Rgb = [255, 255, 255];
	for (const layer of [...layers].reverse())
		ground = over(parseColour(layer), ground);
	const { rgb, alpha } = parseColour(fg);
	return contrast(over({ rgb, alpha: alpha * shown }, ground), ground);
}

/** What fails: each probe under its minimum, with the figure, so that a failure names the thing. */
export function failures(probes: Probes, words = 4.5, marks = 3): string[] {
	const out: string[] = [];
	for (const p of probes.text) {
		const r = ratio(p.fg, p.layers, p.shown);
		if (r < words) out.push(`${p.what}: ${r.toFixed(2)}:1, needs ${words}`);
	}
	for (const p of probes.graphics) {
		const r = ratio(p.fg, p.layers, p.shown);
		if (r < marks) out.push(`${p.what}: ${r.toFixed(2)}:1, needs ${marks}`);
	}
	return out;
}

/** The ring a focused element draws, as the browser resolved it. */
export const ring = (locator: Locator) =>
	locator.evaluate((el) => {
		const s = getComputedStyle(el);
		return {
			style: s.outlineStyle,
			width: s.outlineWidth,
			offset: s.outlineOffset,
			colour: s.outlineColor,
			ground: (() => {
				const clear = (c: string) =>
					c === "rgba(0, 0, 0, 0)" || c === "transparent";
				const out: string[] = [];
				// A ring inside its control's edge lies on the control itself.
				const inside = Number.parseFloat(s.outlineOffset) < 0;
				let e = inside ? el : el.parentElement;
				for (; e; e = e.parentElement) {
					const c = getComputedStyle(e).backgroundColor;
					if (!clear(c)) out.push(c);
				}
				return out;
			})(),
		};
	});

/** What has focus, in words a test can compare: the role and the name where there is one. */
export const focused = (page: Page) =>
	page.evaluate(() => {
		const el = document.activeElement;
		if (!el || el === document.body) return null;
		return {
			tag: el.tagName.toLowerCase(),
			role: el.getAttribute("role"),
			text: (el.getAttribute("aria-label") ?? el.textContent ?? "")
				.trim()
				.replace(/\s+/g, " "),
		};
	});
