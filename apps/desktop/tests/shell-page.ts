// What the workspace shell's tests share: the development-only frame at /?shell (it is not in the production build, so these
// tests run against the development server that playwright.config.ts starts), and the five windows of
// docs/design/design-system.md, section 4.
import { expect, type Locator, type Page } from "@playwright/test";
import { DEV } from "./components-page";

export { DEV };

export type Hosted = "sidebar" | "inspector" | "dock" | "agent";

/** The five windows of section 4's table, with the canvas width and the layout it names. */
export const FIVE_WINDOWS = [
	{ width: 1360, height: 860, band: "wide", canvas: 664 },
	{ width: 1280, height: 800, band: "wide", canvas: 584 },
	{ width: 960, height: 1080, band: "medium", canvas: 512 },
	{ width: 900, height: 640, band: "medium", canvas: 480 },
	{ width: 720, height: 900, band: "narrow", canvas: 672 },
] as const;

export const THEMES = ["dark", "light"] as const;

export type OpenOptions = {
	width: number;
	height: number;
	theme?: (typeof THEMES)[number];
	project?: string;
	/** The regions that have a view; all of them when left out. */
	hosted?: Hosted[];
	/** The agent panel on the left of the sidebar and the canvas. */
	agent?: "left";
	/** What the canvas holds: a viewer (the default) or Start, which has no viewer and so no inspector. */
	holds?: "start";
	/** A value to put in the layout's storage before the page loads, by project key. */
	stored?: Record<string, unknown>;
};

export const layoutKey = (project: string) => `isd.layout.v2:${project}`;

/** Open the frame at a window size and wait until it has drawn. */
export async function openShell(page: Page, options: OpenOptions) {
	const {
		width,
		height,
		theme = "dark",
		project,
		hosted,
		stored,
		agent,
		holds,
	} = options;
	await page.setViewportSize({ width, height });
	if (stored) {
		await page.addInitScript((entries) => {
			for (const [key, value] of Object.entries(entries))
				localStorage.setItem(
					key,
					typeof value === "string" ? value : JSON.stringify(value),
				);
		}, stored);
	}
	const query = new URLSearchParams({ shell: "", theme });
	if (project) query.set("project", project);
	if (hosted) query.set("hosted", hosted.join(","));
	if (agent) query.set("agent", agent);
	if (holds) query.set("canvas", holds);
	await page.goto(`/?${query.toString().replace("shell=", "shell")}`);
	await expect(page.locator("[data-shell]")).toBeVisible({ timeout: 30_000 });
	await expect(page.locator('[data-region="canvas"]')).toBeVisible();
	await expectOptionsTookEffect(page, options);
}

/**
 * Every option a test asks for has changed the page. The page ignores a query it does not read, so a test could pass an option
 * that did nothing and go on testing the default: `agent=left` was never read, and the frame test "with the agent panel on the
 * left" ran the right-hand layout a second time. A test can no longer open the page with an option that did nothing.
 */
async function expectOptionsTookEffect(page: Page, options: OpenOptions) {
	const { theme = "dark", project, hosted, agent, holds, stored } = options;
	await expect(page.locator("html"), "the theme option").toHaveAttribute(
		"data-theme",
		theme,
	);
	if (project)
		await expect(
			page.getByRole("button", { name: `Project ${project}` }),
			"the project option",
		).toBeVisible();
	if (hosted)
		for (const name of ["sidebar", "dock", "agent"] as const)
			await expect(
				page.locator(`[data-region="${name}"]`),
				`the hosted option: ${name}`,
			).toHaveCount(hosted.includes(name) ? 1 : 0);
	if (hosted && !hosted.includes("inspector"))
		await expect(
			page.locator('[data-region="inspector"]'),
			"the hosted option: inspector",
		).toHaveCount(0);
	if (agent)
		await expect(
			page.locator("[data-shell]"),
			"the agent option",
		).toHaveAttribute("data-agent-side", agent);
	if (holds === "start") {
		await expect(
			page.getByText("Stand-in Start"),
			"the canvas option",
		).toBeVisible();
		await expect(page.locator("[data-viewer-body]")).toHaveCount(0);
	}
	if (stored)
		for (const key of Object.keys(stored))
			expect(
				await page.evaluate((k) => localStorage.getItem(k), key),
				`the stored option: ${key}`,
			).not.toBeNull();
}

export type RegionName =
	| "topbar"
	| "sidebar"
	| "canvas"
	| "inspector"
	| "dock"
	| "agent"
	| "status"
	| "rail";

export const region = (page: Page, name: RegionName): Locator =>
	page.locator(`[data-region="${name}"]`);

export type Box = { x: number; y: number; width: number; height: number };

/** A region's box, or null when it is not drawn (hidden, or not there). */
export async function box(page: Page, name: RegionName): Promise<Box | null> {
	const el = region(page, name);
	if ((await el.count()) === 0) return null;
	if (!(await el.first().isVisible())) return null;
	return el.first().boundingBox();
}

export async function widthOf(page: Page, name: RegionName) {
	return (await box(page, name))?.width ?? 0;
}
export async function heightOf(page: Page, name: RegionName) {
	return (await box(page, name))?.height ?? 0;
}

/** The toggle in the top bar for a region. */
export const toggle = (
	page: Page,
	name: "sidebar" | "dock" | "inspector" | "agent",
) => page.locator(`[data-toggle="${name}"]`);

export const divider = (page: Page, name: string) =>
	page.locator(`[data-region-divider="${name}"]`);

/** The scroll state of the window: it never has any. */
export async function windowScrolls(page: Page) {
	return page.evaluate(() => {
		const root = document.documentElement;
		const body = document.body;
		return {
			x: Math.max(
				root.scrollWidth - root.clientWidth,
				body.scrollWidth - root.clientWidth,
			),
			y: Math.max(
				root.scrollHeight - root.clientHeight,
				body.scrollHeight - root.clientHeight,
			),
		};
	});
}

/** The storage under the project's key, parsed; null when nothing is stored. */
export async function storedLayout(page: Page, project = "alpha") {
	return page.evaluate((key) => {
		const raw = localStorage.getItem(key);
		return raw === null ? null : JSON.parse(raw);
	}, layoutKey(project));
}

/** The element that has focus, described so a test can say where focus is. */
export async function focusedIn(page: Page, name: RegionName) {
	return page.evaluate((selector) => {
		const el = document.querySelector(selector);
		return Boolean(
			el && document.activeElement && el.contains(document.activeElement),
		);
	}, `[data-region="${name}"]`);
}

export const MOD = "ControlOrMeta";

/**
 * Act as macOS, or as Windows and Linux, whatever the tests run on, and give the key that is Mod there. In a terminal only the
 * Command combinations are Studio's (docs/design/workspace-interaction.md, section 11), so a test that presses Mod with a key
 * from inside one says which system it means: MOD is the key of the computer the test happens to run on. Before `openShell`.
 */
export async function actAs(page: Page, system: "mac" | "other") {
	await page.addInitScript(
		(platform) =>
			Object.defineProperty(navigator, "platform", { get: () => platform }),
		system === "mac" ? "MacIntel" : "Linux x86_64",
	);
	return system === "mac" ? "Meta" : "Control";
}

/** Wait until what moves has stopped: a sheet slides in, and a box measured while it does is not where it will be. */
export async function settle(page: Page) {
	await page.evaluate(() =>
		Promise.all(
			document.getAnimations().map((a) => a.finished.catch(() => null)),
		),
	);
}

/** Resize the window and wait for the frame to have drawn the layout for it (a resize event is delivered on the next frame). */
export async function resizeTo(page: Page, width: number, height: number) {
	await page.setViewportSize({ width, height });
	await page.evaluate(
		() =>
			new Promise((done) =>
				requestAnimationFrame(() => requestAnimationFrame(() => done(null))),
			),
	);
}

/** One thing a region holds, measured from the region's own inner edges (inside its hairlines), in CSS px. */
export type Held = {
	what: string;
	/** Which of the region's rows it is in, from the top: the header, what is between, and the last row. */
	row: number;
	control: boolean;
	/** A button with an icon and no words. */
	icon: boolean;
	left: number;
	right: number;
	/** From the region's edge to the first letter; null when it has no words, or has an edge of its own round them. */
	words: number | null;
	top: number;
	width: number;
	height: number;
	/** From the row's inner edges to the thing's, above and below. */
	above: number;
	below: number;
};
export type RegionGrid = {
	name: string;
	/** Where the rule under the region's first row ends, from the top of the window; and that row's height with its rule. */
	firstRule: number;
	firstRow: number;
	held: Held[];
};

/**
 * What each region holds and how far it is from the region's edges, read from what is drawn: controls by their box, words that
 * are in no control by the box they may fill. A control as wide as its region is a list's row, and what counts is where the
 * things in it stand. It knows no class and no variable of the frame, so it cannot agree with a mistake.
 */
export async function gridOf(page: Page): Promise<RegionGrid[]> {
	return page.evaluate(() => {
		const CONTROL =
			'button, input, textarea, select, a[href], [role="tab"], [role="option"]';
		const seen = (el: Element) => {
			const b = el.getBoundingClientRect();
			return (
				b.width > 0 &&
				b.height > 0 &&
				getComputedStyle(el).visibility !== "hidden" &&
				!el.closest("[inert]")
			);
		};
		const px = (v: string) => Number.parseFloat(v) || 0;
		// Scrolled out of sight: its middle is outside a part that clips it.
		const clipped = (el: Element) => {
			const b = el.getBoundingClientRect();
			const middle = (b.top + b.bottom) / 2;
			for (let up = el.parentElement; up; up = up.parentElement) {
				if (getComputedStyle(up).overflowY === "visible") continue;
				const c = up.getBoundingClientRect();
				if (middle < c.top || middle > c.bottom) return true;
			}
			return false;
		};
		const inner = (el: Element) => {
			const b = el.getBoundingClientRect();
			const s = getComputedStyle(el);
			return {
				left: b.left + px(s.borderLeftWidth),
				right: b.right - px(s.borderRightWidth),
				top: b.top + px(s.borderTopWidth),
				bottom: b.bottom - px(s.borderBottomWidth),
			};
		};
		const out: RegionGrid[] = [];
		for (const region of document.querySelectorAll<HTMLElement>(
			"[data-region]",
		)) {
			if (!seen(region)) continue;
			const own = (el: Element) => el.closest("[data-region]") === region;
			const box = inner(region);
			const all = [...region.querySelectorAll<HTMLElement>("*")].filter(
				(el) => own(el) && seen(el) && !clipped(el),
			);
			// The rows are what the region's full-width rules divide it into.
			const wide = (el: Element) =>
				el.getBoundingClientRect().width >= box.right - box.left - 1;
			const lines = all
				.filter((el) => wide(el))
				.flatMap((el) => {
					const s = getComputedStyle(el);
					const b = el.getBoundingClientRect();
					return [
						...(px(s.borderBottomWidth) > 0 ? [b.bottom] : []),
						...(px(s.borderTopWidth) > 0 ? [b.top + 1] : []),
					];
				})
				.filter((y) => y < box.bottom - 0.5 && y > box.top + 1)
				.sort((a, b) => a - b)
				.filter((y, i, a) => i === 0 || y - a[i - 1] > 1);
			const held: Held[] = [];
			for (const el of all) {
				const control = el.matches(CONTROL);
				if (!control) {
					if (el.closest(CONTROL)) continue;
					const words = [...el.childNodes].some(
						(n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
					);
					if (!words || el.closest("legend, .sr-only")) continue;
				}
				const b = el.getBoundingClientRect();
				const s = getComputedStyle(el);
				const pad =
					control && !wide(el)
						? { l: 0, r: 0 }
						: { l: px(s.paddingLeft), r: px(s.paddingRight) };
				const middle = (b.top + b.bottom) / 2;
				const first = [...document.createTreeWalker(el, 4).root.childNodes]
					.concat(...[...el.children].map((c) => [...c.childNodes]))
					.find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
				const letters = document.createRange();
				if (first) letters.selectNodeContents(first);
				const row = lines.filter((y) => y <= middle).length;
				const top = row === 0 ? box.top : lines[row - 1];
				const bottom = (lines[row] ?? box.bottom + 1) - 1;
				held.push({
					what: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 28)}"`,
					row,
					control,
					icon: control && !el.textContent?.trim() && el.tagName === "BUTTON",
					left: b.left + pad.l - box.left,
					right: box.right - (b.right - pad.r),
					words:
						first && px(s.borderLeftWidth) === 0
							? letters.getBoundingClientRect().left - box.left
							: null,
					top: b.top,
					width: b.width,
					height: b.height,
					above: b.top - top,
					below: bottom - b.bottom,
				});
			}
			out.push({
				name: region.dataset.region ?? "",
				firstRule: lines[0] ?? box.bottom,
				firstRow: (lines[0] ?? box.bottom) - box.top,
				held,
			});
		}
		return out;
	});
}
