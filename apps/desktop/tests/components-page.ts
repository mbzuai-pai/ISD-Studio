// What the component tests share: the development-only gallery at /?components (it is not in the production build, so
// these tests run against the development server that playwright.config.ts starts), and the measuring of colour on the
// rendered page.
import { expect, type Locator, type Page } from "@playwright/test";
import {
	contrast,
	over,
	parseColour,
	type Rgb,
} from "../src/design-system/colour";

/** The development server of playwright.config.ts. */
export const DEV = "http://127.0.0.1:5175";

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
	size?: number;
};

export type Probes = { text: Probe[]; graphics: Probe[] };

/**
 * Reads the colours of everything a person sees inside `root`: every piece of visible text, and every graphic that carries
 * meaning (a glyph, a dot, a bar, a selection bar or outline). Runs in the page.
 */
export function probe(root: Locator): Promise<Probes> {
	return root.evaluate((rootElement) => {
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
		const visible = (el: Element) => {
			const s = getComputedStyle(el);
			return (
				s.visibility !== "hidden" &&
				s.display !== "none" &&
				Number(s.opacity) !== 0 &&
				el.getClientRects().length > 0
			);
		};
		const name = (el: Element) =>
			`${el.getAttribute("data-slot") ?? el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 48)}"`;

		const text: {
			what: string;
			fg: string;
			layers: string[];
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
				size: Number.parseFloat(s.fontSize),
			});
		}

		const graphics: { what: string; fg: string; layers: string[] }[] = [];
		// Glyphs: Lucide draws them with `currentColor`.
		for (const el of rootElement.querySelectorAll("svg")) {
			if (!visible(el)) continue;
			graphics.push({
				what: `glyph in ${name(el.closest("[data-slot], button, [role]") ?? el)}`,
				fg: getComputedStyle(el).color,
				layers: layersOf(el.parentElement),
			});
		}
		// Dots and bars are drawn with their own background.
		for (const el of rootElement.querySelectorAll(
			'[data-slot="unseen-dot"], [data-slot="change-marker"][data-variant="bar"], [role="img"][aria-label="a tab in the list has not been looked at"], button[aria-label$="unsaved changes"] > span[aria-hidden]',
		)) {
			if (!visible(el)) continue;
			graphics.push({
				what: name(el),
				fg: getComputedStyle(el).backgroundColor,
				layers: layersOf(el.parentElement),
			});
		}
		// Selection and state bars (a selected row, the selected tab, a chip that follows, a pinned chip, a checked
		// menu item) are a pseudo-element drawn over the part's own ground, never a shadow, so that forced colours keeps them.
		for (const el of rootElement.querySelectorAll(
			'[role="option"][aria-selected="true"], [data-selected], [data-slot="ref-chip"][data-following], [aria-pressed="true"], [role="menuitemcheckbox"][aria-checked="true"]',
		)) {
			if (!visible(el)) continue;
			const bar = (["::before", "::after"] as const)
				.map((p) => getComputedStyle(el, p))
				.find((s) => s.content !== "none");
			graphics.push({
				what: `bar of ${name(el)}${bar ? "" : " (none drawn)"}`,
				fg: bar ? bar.backgroundColor : "rgba(0, 0, 0, 0)",
				layers: layersOf(el),
			});
		}
		// Outlines that carry a state: a chip that follows, one that cannot be found, an agent's mark, an error box.
		for (const el of rootElement.querySelectorAll(
			'[data-slot="ref-chip"][data-following], [data-slot="ref-chip"][data-state="missing"], [data-slot="ref-chip"][data-state="unresolved"], [data-slot="ref-chip"][data-agent], [role="alert"]',
		)) {
			const s = getComputedStyle(el);
			if (!visible(el) || s.borderTopWidth === "0px") continue;
			graphics.push({
				what: `outline of ${name(el)}`,
				fg: s.borderTopColor,
				layers: layersOf(el.parentElement),
			});
		}
		return { text, graphics };
	});
}

/** The contrast of a colour over the stack of backgrounds a browser reported, nearest first. */
export function ratio(fg: string, layers: string[]): number {
	let ground: Rgb = [255, 255, 255];
	for (const layer of [...layers].reverse())
		ground = over(parseColour(layer), ground);
	return contrast(over(parseColour(fg), ground), ground);
}

/** What fails: each probe under its minimum, with the figure, so that a failure names the thing. */
export function failures(probes: Probes, words = 4.5, marks = 3): string[] {
	const out: string[] = [];
	for (const p of probes.text) {
		const r = ratio(p.fg, p.layers);
		if (r < words) out.push(`${p.what}: ${r.toFixed(2)}:1, needs ${words}`);
	}
	for (const p of probes.graphics) {
		const r = ratio(p.fg, p.layers);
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
				for (let e: Element | null = el.parentElement; e; e = e.parentElement) {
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
