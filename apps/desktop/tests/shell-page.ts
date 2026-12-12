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
