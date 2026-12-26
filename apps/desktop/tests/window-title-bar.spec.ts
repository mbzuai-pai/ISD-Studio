// The window's title bar (docs/design/design-system.md, sections 4 and 9). On macOS the window has none of its own: the system
// draws its three buttons over the page's first row, and the empty parts of that row move the window. No test can move the real
// window; these hold what decides it: the window's configuration, the one permission, and which points of the rows Tauri takes for
// a title bar. The rule below is Tauri's own (2.13, `window/scripts/drag.js`).
import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { DEV, openShell } from "./shell-page";

test.describe("the window's configuration", () => {
	const config = JSON.parse(
		readFileSync(
			new URL("../src-tauri/tauri.conf.json", import.meta.url),
			"utf8",
		),
	);

	test("it opens at 1360 × 860 inside the screen, and is never smaller than 640 × 512", () => {
		const [main, ...others] = config.app.windows;
		expect(others).toEqual([]);
		expect(main).toMatchObject({
			width: 1360,
			height: 860,
			minWidth: 640,
			minHeight: 512,
			preventOverflow: true,
		});
	});

	test("the page draws the title row; the middle of the system's buttons is the middle of the row", () => {
		expect(config.app.windows[0]).toMatchObject({
			titleBarStyle: "Overlay",
			hiddenTitle: true,
			// With the macOS 15 SDK the buttons' middle is 2 px below this: 22 px, half the row.
			trafficLightPosition: { x: 16, y: 20 },
		});
	});

	test("the page may do what Tauri lets every page do, and start to move the window; nothing else", () => {
		expect(config.app.security.capabilities).toEqual([
			{
				identifier: "workspace",
				// It says why the page may do more than the defaults.
				description: expect.stringContaining("dragged by the page"),
				windows: ["main"],
				permissions: ["core:default", "core:window:allow-start-dragging"],
			},
		]);
	});
});

/** What a press at each point would do: move the window, or go to what is there. */
function movesAt(page: Page, points: { x: number; y: number }[]) {
	return page.evaluate((all) => {
		const TAGS = [
			"A",
			"BUTTON",
			"INPUT",
			"SELECT",
			"TEXTAREA",
			"LABEL",
			"SUMMARY",
		];
		const ROLES = [
			"button",
			"link",
			"menuitem",
			"tab",
			"checkbox",
			"radio",
			"switch",
			"option",
		];
		const clickable = (el: HTMLElement) =>
			TAGS.includes(el.tagName) ||
			(el.hasAttribute("contenteditable") &&
				el.getAttribute("contenteditable") !== "false") ||
			(el.hasAttribute("tabindex") && el.getAttribute("tabindex") !== "-1") ||
			ROLES.includes(el.getAttribute("role") ?? "");
		return all.map(({ x, y }) => {
			const hit = document.elementFromPoint(x, y);
			for (let el = hit; el; el = el.parentElement) {
				if (!(el instanceof HTMLElement)) continue;
				const attr = el.getAttribute("data-tauri-drag-region");
				if (clickable(el) && attr === null) return false;
				if (attr === null) continue;
				if (attr === "false") return false;
				if (attr === "deep") return true;
				return el === hit;
			}
			return false;
		});
	}, points);
}

/** The middle of everything in the first row that can be pressed and is in view. */
const controlsAtTheTop = (page: Page) =>
	page.evaluate(() =>
		[
			...document.querySelectorAll<HTMLElement>(
				'[data-shell] :is(button, [role="tab"], input, a)',
			),
		]
			.map((el) => ({ el, box: el.getBoundingClientRect() }))
			.map(({ el, box }) => ({
				name: el.getAttribute("aria-label") ?? el.textContent ?? "",
				x: box.x + box.width / 2,
				y: box.y + box.height / 2,
				el,
			}))
			.filter(({ el, x, y }) => {
				const hit = document.elementFromPoint(x, y);
				return y > 0 && y < 44 && hit !== null && el.contains(hit);
			})
			.map(({ name, x, y }) => ({ name, x, y })),
	);

test.describe("what moves the window", () => {
	test.use({ baseURL: DEV });

	for (const [width, height] of [
		[1440, 900],
		[1100, 760],
		[720, 450],
	] as const) {
		test(`at ${width}, the empty parts of the first row do, and nothing that can be pressed`, async ({
			page,
		}) => {
			await openShell(page, { width, height });
			const row = Array.from({ length: Math.floor(width / 4) }, (_, i) => ({
				x: 4 * i + 2,
				y: 22,
			}));
			const moves = await movesAt(page, row);
			// From the left edge to the sidebar's toggle, where the system's buttons are, the row is empty.
			expect(
				row.filter(({ x }, i) => x < 78 && !moves[i]),
				"beside the window's buttons",
			).toEqual([]);
			// And there is somewhere to take the window by: a stretch of 80 px that has nothing in it, clear of those buttons.
			let longest = 0;
			let run = 0;
			row.forEach(({ x }, i) => {
				run = moves[i] && x > 118 ? run + 4 : 0;
				longest = Math.max(longest, run);
			});
			expect(longest, "the longest empty stretch").toBeGreaterThanOrEqual(80);

			const controls = await controlsAtTheTop(page);
			expect(controls.length).toBeGreaterThan(3);
			const taken = await movesAt(page, controls);
			expect(
				controls.filter((_, i) => taken[i]).map(({ name }) => name),
			).toEqual([]);

			// Nothing below the row does.
			const below = await movesAt(
				page,
				row.flatMap(({ x }) => [46, 60, height / 2].map((y) => ({ x, y }))),
			);
			expect(below.filter(Boolean)).toEqual([]);
		});
	}

	test("the first row of the sidebar's slide-over does too", async ({
		page,
	}) => {
		await openShell(page, { width: 1100, height: 760 });
		await page.locator("[data-toggle=sidebar]").click();
		await expect(page.locator('[data-region="sidebar"]')).toBeVisible();
		await expect
			.poll(() =>
				movesAt(page, [
					{ x: 60, y: 22 },
					{ x: 150, y: 22 },
					{ x: 100, y: 22 },
				]),
			)
			// The third point is the toggle.
			.toEqual([true, true, false]);
	});

	test("where the system draws a title bar above the page, nothing in the page does", async ({
		page,
	}) => {
		for (const width of [1440, 720]) {
			await openShell(page, { width, height: 760, buttons: "none" });
			await expect(page.locator("[data-tauri-drag-region]")).toHaveCount(0);
		}
	});
});

test.describe("version 1's pages in this window", () => {
	/** What tells the app's own window on macOS from a browser. */
	const openAs = async (page: Page, platform: string, app: boolean) => {
		await page.addInitScript(
			({ platform, app }) => {
				Object.defineProperty(navigator, "platform", { get: () => platform });
				if (app) Object.assign(window, { isTauri: true, webkit: {} });
			},
			{ platform, app },
		);
		await page.goto("/");
		await expect(page.locator("header").first()).toBeVisible();
	};

	test("on macOS their first row leaves the window's buttons their room, and moves the window", async ({
		page,
	}) => {
		await openAs(page, "MacIntel", true);
		const mark = await page
			.getByRole("heading", { level: 1 })
			.first()
			.boundingBox();
		expect(mark?.y).toBeGreaterThanOrEqual(44);
		for (const button of await page
			.locator("header")
			.first()
			.getByRole("button")
			.all())
			expect((await button.boundingBox())?.y).toBeGreaterThanOrEqual(44);
		expect(
			await movesAt(page, [
				{ x: 100, y: 22 },
				{ x: 600, y: 22 },
			]),
		).toEqual([true, true]);
	});

	/** How far the colours in a part of the window are apart, in steps of 255. Not how many there are: under the top bar, which
	 *  is a tenth transparent and blurs what is behind it, one plain colour comes out one step apart on some systems. */
	const contrastIn = async (
		page: Page,
		clip: { x: number; y: number; width: number; height: number },
	) => {
		const png = (await page.screenshot({ clip })).toString("base64");
		return page.evaluate(async (png) => {
			const image = new Image();
			image.src = `data:image/png;base64,${png}`;
			await image.decode();
			const canvas = document.createElement("canvas");
			canvas.width = image.width;
			canvas.height = image.height;
			const on = canvas.getContext("2d", { willReadFrequently: true });
			if (!on) throw new Error("no canvas");
			on.drawImage(image, 0, 0);
			const { data } = on.getImageData(0, 0, canvas.width, canvas.height);
			let apart = 0;
			for (let i = 0; i < data.length; i++)
				apart = Math.max(apart, Math.abs(data[i] - data[i % 4]));
			return apart;
		}, png);
	};

	const PLAIN = 2;
	const LINE = 8;

	// The buttons stand at 16 to 70 px (76 with the newest SDK) and the narrow sidebar is 56 px wide.
	for (const [width, state] of [
		[640, "narrow"],
		[1360, "wide"],
	] as const)
		test(`on macOS nothing is drawn where the window's buttons stand, beside the ${state} sidebar`, async ({
			page,
		}) => {
			await page.emulateMedia({ reducedMotion: "reduce" });
			await page.setViewportSize({ width, height: 512 });
			await openAs(page, "MacIntel", true);
			const nav = page.getByRole("navigation", {
				name: "Workspace navigation",
			});
			await expect(nav).toHaveCSS("width", width === 640 ? "56px" : "264px");
			const buttons = { x: 8, y: 0, width: 72, height: 44 };
			expect(await contrastIn(page, buttons)).toBeLessThanOrEqual(PLAIN);
			// Also when the page has been scrolled under them.
			await page.mouse.move(width - 100, 400);
			await page.mouse.wheel(0, 300);
			await expect
				.poll(() => page.evaluate(() => window.scrollY))
				.toBeGreaterThan(0);
			// As far as the narrow sidebar's edge: beside it the page shows through the top bar.
			expect(
				await contrastIn(page, { ...buttons, width: 49 }),
			).toBeLessThanOrEqual(PLAIN);
			// Under that row the sidebar has its edge.
			const edge = { x: width === 640 ? 54 : 262, y: 48, width: 4, height: 8 };
			expect(await contrastIn(page, edge)).toBeGreaterThan(LINE);
			// It is the one pixel between the sidebar and the page.
			expect(await contrastIn(page, { ...edge, width: 2 })).toBeLessThanOrEqual(
				PLAIN,
			);
			expect(await contrastIn(page, { ...edge, width: 3 })).toBeGreaterThan(
				LINE,
			);
			expect((await page.locator("header").first().boundingBox())?.x).toBe(
				edge.x + 3,
			);
		});

	for (const width of [1099, 1360, 1440])
		test(`the sidebar stays where it is when a page is scrolled to its end, ${width} px wide`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 860 });
			await page.goto(`${DEV}/?fixture`);
			// Each with a part that is there once the page is.
			for (const [name, part] of [
				["Projects", "All projects"],
				["Jobs", "Jobs"],
				["Single sequence", "Prediction setup"],
				["Predict", "Prediction setup"],
				["Train", "Training setup"],
				["Compare", "Comparison setup"],
				["Atlas", "Feature explorer"],
			] as const) {
				const entry = page
					.locator("nav, aside")
					.getByRole("button", { name, exact: true })
					.first();
				await entry.click();
				await expect(entry).toHaveAttribute("aria-current", "page");
				await expect(
					page.getByRole("heading", { name: part, exact: true }),
				).toBeVisible();
				// The options of the Atlas come after its heading, and are what stood out of their panel.
				if (name === "Atlas")
					await expect(
						page.locator("aside input[type=checkbox]").first(),
					).toBeAttached();
				const at = await entry.boundingBox();
				// What stands out of a panel that scrolls can make the page longer than what the sidebar stands beside.
				await page.evaluate(() => scrollTo(0, document.body.scrollHeight * 2));
				expect(await entry.boundingBox(), name).toEqual(at);
			}
		});

	test("in a browser the narrow sidebar's edge runs to the top", async ({
		page,
	}) => {
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.setViewportSize({ width: 640, height: 512 });
		await openAs(page, "MacIntel", false);
		await expect(
			page.getByRole("navigation", { name: "Workspace navigation" }),
		).toHaveCSS("width", "56px");
		expect(
			await contrastIn(page, { x: 54, y: 0, width: 4, height: 8 }),
		).toBeGreaterThan(LINE);
	});

	for (const [name, platform, app] of [
		["in the app on another system", "Win32", true],
		["in a browser on a Mac", "MacIntel", false],
	] as const)
		test(`${name} they stand where they did`, async ({ page }) => {
			await openAs(page, platform, app);
			expect((await page.locator("header").first().boundingBox())?.height).toBe(
				48,
			);
		});
});
