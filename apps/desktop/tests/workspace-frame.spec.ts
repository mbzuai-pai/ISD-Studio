// The frame of the workspace shell at /?shell: the five windows of docs/design/design-system.md section 4, the floor with one
// sheet on it and the hairlines between what scrolls on its own, a window that never scrolls, regions that have no view, and the heights
// the frame exposes to what it hosts.
import { expect, type Page, test } from "@playwright/test";
import {
	box,
	DEV,
	divider,
	FIVE_WINDOWS,
	heightOf,
	layoutKey,
	MOD,
	openShell,
	region,
	settle,
	THEMES,
	toggle,
	widthOf,
	windowScrolls,
} from "./shell-page";

test.use({ baseURL: DEV });

/** The colour a token has in this theme, as the browser computes it. */
async function tokenColour(
	page: Page,
	token: string,
	property = "background-color",
) {
	return page.evaluate(
		([t, p]) => {
			const probe = document.createElement("div");
			probe.style.setProperty(p, `var(${t})`);
			if (p.startsWith("border")) probe.style.border = `1px solid var(${t})`;
			document.body.append(probe);
			const value = getComputedStyle(probe).getPropertyValue(
				p.startsWith("border") ? "border-top-color" : p,
			);
			probe.remove();
			return value;
		},
		[token, property],
	);
}

const style = (
	page: Page,
	name: Parameters<typeof region>[1],
	property: string,
) =>
	region(page, name)
		.first()
		.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), property);

/** The ground a region is seen on: its own, or that of the nearest thing behind it that has one. */
const groundOf = (page: Page, name: Parameters<typeof region>[1]) =>
	region(page, name)
		.first()
		.evaluate((el) => {
			for (let at: Element | null = el; at; at = at.parentElement) {
				const ground = getComputedStyle(at).backgroundColor;
				if (ground !== "rgba(0, 0, 0, 0)") return ground;
			}
			return null;
		});

test.describe("the five windows of the table", () => {
	for (const w of FIVE_WINDOWS) {
		test(`${w.width} × ${w.height}: ${w.band}, canvas ${w.canvas}`, async ({
			page,
		}) => {
			await openShell(page, w);
			await expect(page.locator("[data-shell]")).toHaveAttribute(
				"data-band",
				w.band,
			);
			expect(await widthOf(page, "canvas")).toBe(w.canvas);
			expect(await heightOf(page, "titlerow")).toBe(44);
			const [sidebar, agent] = [
				await widthOf(page, "sidebar"),
				await widthOf(page, "agent"),
			];
			if (w.band === "wide") {
				expect(sidebar).toBe(264);
				expect(agent).toBe(400);
				expect(sidebar + w.canvas + agent).toBe(w.width);
			} else if (w.band === "medium") {
				// The sidebar lies over the window when it is asked for; the agent panel has its own width in both.
				expect(sidebar).toBe(0);
				expect(agent).toBe(w.width - w.canvas);
				expect(agent).toBe(400);
			} else {
				// One main region at a time: the agent panel is kept, not drawn.
				expect(sidebar).toBe(0);
				expect(agent).toBe(0);
				expect(w.canvas).toBe(w.width);
			}
			// The title row is the regions' own first row, so they are as high as the window; below 868 px it is a row over them.
			const over = w.band === "narrow" ? 44 : 0;
			expect(await heightOf(page, "canvas")).toBe(w.height - over);
			if (w.band !== "narrow")
				expect(await heightOf(page, "agent")).toBe(w.height);
			expect(await heightOf(page, "sidebar")).toBe(
				w.band === "wide" ? w.height : 0,
			);
		});
	}

	// With the default sizes: the inspector's width and what the viewer keeps.
	for (const [width, height, wide, viewer] of [
		[1360, 860, 300, 396],
		[1280, 800, 300, 316],
		[960, 1080, 280, 280],
		[900, 640, 260, 240],
	])
		test(`at ${width} × ${height} the inspector stands beside the viewer, below its bar, and nothing is covered`, async ({
			page,
		}) => {
			await openShell(page, { width, height });
			const body = page.locator("[data-viewer-body]");
			const before = await body.boundingBox();
			await toggle(page, "inspector").click();
			const inspector = region(page, "inspector");
			await expect(inspector).toBeVisible();
			expect(await body.boundingBox()).toEqual(before);
			const own = await body.locator("> div").first().boundingBox();
			const b = await inspector.boundingBox();
			if (!own || !b || !before) throw new Error("it is not drawn");
			expect([b.width, own.width]).toEqual([wide, viewer]);
			expect([own.x + own.width, b.x + b.width, b.y]).toEqual([
				b.x,
				before.x + before.width,
				before.y,
			]);
			// The viewer's own control at its right edge is all there.
			const control = page.getByRole("button", {
				name: "Stand-in viewer control",
			});
			expect(
				await control.evaluate((el) => {
					const c = el.getBoundingClientRect();
					return [c.left + 1, (c.left + c.right) / 2, c.right - 1].every(
						(x) => document.elementFromPoint(x, (c.top + c.bottom) / 2) === el,
					);
				}),
			).toBe(true);
			expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
		});

	test("no drag of a divider changes how the inspector stands: it narrows, and the viewer never goes under it", async ({
		page,
	}) => {
		// 400 + 480 + 400: the widest sidebar leaves the canvas its least.
		await openShell(page, { width: 1280, height: 860 });
		await toggle(page, "inspector").click();
		const body = page.locator("[data-viewer-body]");
		const seen = async () => {
			const own = await body.locator("> div").first().boundingBox();
			const b = await region(page, "inspector").boundingBox();
			if (!own || !b) throw new Error("it is not drawn");
			expect(own.x + own.width).toBe(b.x);
			expect(own.width).toBeGreaterThanOrEqual(220);
			return b.width;
		};
		const line = await divider(page, "sidebar").boundingBox();
		if (!line) throw new Error("no divider");
		await page.mouse.move(line.x + 4, 400);
		await page.mouse.down();
		const widths: number[] = [];
		for (let x = 0; x <= 200; x += 10) {
			await page.mouse.move(line.x + 4 + x, 400);
			widths.push(await seen());
		}
		await page.mouse.up();
		expect(widths[0]).toBe(300);
		// The canvas ends at its least, 480, and the inspector at its own.
		expect(widths.at(-1)).toBe(260);
		expect(widths).toEqual([...widths].sort((a, b) => b - a));
		// What the person set comes back with the room.
		await toggle(page, "sidebar").click();
		expect(await seen()).toBe(300);
	});
});

test.describe("one sheet on the floor", () => {
	const REGIONS = [
		"titlerow",
		"sidebar",
		"canvas",
		"inspector",
		"dock",
		"agent",
	] as const;

	for (const theme of THEMES) {
		test(`${theme} theme: the sidebar and the title row are on the floor, the rest is one sheet, and no region has a tone, a corner or a shadow of its own`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860, theme });
			// Open the regions that are closed by default, so that all six are drawn.
			await page.keyboard.press(`${MOD}+I`);
			await page.keyboard.press(`${MOD}+J`);
			for (const name of REGIONS)
				await expect(region(page, name)).toBeVisible();
			const floor = await tokenColour(page, "--ink");
			const surface = await tokenColour(page, "--ink-2");
			expect(floor).not.toBe(surface);
			for (const name of ["titlerow", "sidebar"] as const)
				expect(await groundOf(page, name), name).toBe(floor);
			for (const name of ["canvas", "inspector", "dock", "agent"] as const)
				expect(await groundOf(page, name), name).toBe(surface);
			for (const name of REGIONS) {
				expect(await style(page, name, "border-top-left-radius"), name).toBe(
					"0px",
				);
				expect(await style(page, name, "box-shadow"), name).toBe("none");
			}
			// The sheet has the two corners that lie on the floor, and one faint edge.
			const sheet = page.locator("[data-slot=sheet]");
			await expect(sheet).toHaveCSS("border-top-left-radius", "12px");
			await expect(sheet).toHaveCSS("border-bottom-left-radius", "12px");
			await expect(sheet).toHaveCSS("border-top-right-radius", "0px");
			await expect(sheet).toHaveCSS("box-shadow", /0px 0px 0px 1px$/);
			// With the sidebar closed there is no floor beside it, and it has neither.
			await page.keyboard.press(`${MOD}+B`);
			await expect(sheet).toHaveCSS("border-top-left-radius", "0px");
			await expect(sheet).toHaveCSS("box-shadow", "none");
		});

		test(`${theme} theme: a 1 px hairline, in the line colour, only between what scrolls on its own`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860, theme });
			await page.keyboard.press(`${MOD}+I`);
			await page.keyboard.press(`${MOD}+J`);
			const line = await tokenColour(page, "--line", "border-color");
			const drawn: string[] = [];
			for (const name of REGIONS)
				for (const side of ["top", "right", "bottom", "left"]) {
					const width = await style(page, name, `border-${side}-width`);
					if (width === "0px") continue;
					drawn.push(`${name} ${side} ${width}`);
					expect(await style(page, name, `border-${side}-color`), name).toBe(
						line,
					);
					expect(await style(page, name, `border-${side}-style`), name).toBe(
						"solid",
					);
				}
			expect(drawn).toEqual([
				"inspector left 1px",
				"dock top 1px",
				"agent left 1px",
			]);
		});
	}

	for (const [width, height] of [
		[1360, 860],
		[900, 640],
		[780, 700],
	])
		test(`no row has a rule under it, at ${width} × ${height}`, async ({
			page,
		}) => {
			await openShell(page, { width, height, notice: "service" });
			await toggle(page, "inspector").click();
			if (width > 868) await toggle(page, "dock").click();
			await settle(page);
			const { rules, looked } = await page.evaluate(() => {
				const rules: string[] = [];
				let looked = 0;
				for (const el of document.querySelectorAll<HTMLElement>(
					"[data-shell] *",
				)) {
					if (el.dataset.region !== undefined || !el.checkVisibility())
						continue;
					looked++;
					const s = getComputedStyle(el);
					const has = (side: string) =>
						Number.parseFloat(s.getPropertyValue(`border-${side}-width`)) > 0;
					// A field has all four.
					if ((has("top") || has("bottom")) && !(has("left") && has("right")))
						rules.push(el.outerHTML.slice(0, 80));
				}
				return { rules, looked };
			});
			expect(looked).toBeGreaterThan(200);
			expect(rules).toEqual([]);
		});
});

test.describe("the window never scrolls", () => {
	const sizes = [
		[640, 512],
		[700, 560],
		[720, 900],
		[867, 600],
		[868, 600],
		[900, 640],
		[1179, 700],
		[1180, 700],
		[1360, 860],
		[1920, 1080],
		[2560, 1200],
		[640, 900],
		[1360, 512],
	] as const;
	for (const [width, height] of sizes) {
		test(`nothing scrolls the window at ${width} × ${height}, with everything open`, async ({
			page,
		}) => {
			await openShell(page, { width, height });
			// Everything that can be open: the inspector and the dock, the sidebar where it is a sheet.
			if (await toggle(page, "inspector").isVisible())
				await toggle(page, "inspector").click();
			if (await toggle(page, "dock").isVisible())
				await toggle(page, "dock").click();
			await settle(page);
			expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
			// Scrolling the window, with a wheel and by script, does not move it.
			await page.mouse.move(width / 2, height / 2);
			await page.mouse.wheel(0, 2000);
			await page.mouse.wheel(2000, 0);
			await page.evaluate(() => window.scrollTo(5000, 5000));
			expect(
				await page.evaluate(() => [window.scrollX, window.scrollY]),
			).toEqual([0, 0]);
			// Every drawn region lies inside the window.
			for (const name of [
				"titlerow",
				"sidebar",
				"canvas",
				"inspector",
				"dock",
				"agent",
			] as const) {
				const b = await box(page, name);
				if (!b) continue;
				expect(b.x, name).toBeGreaterThanOrEqual(0);
				expect(b.y, name).toBeGreaterThanOrEqual(0);
				expect(b.x + b.width, name).toBeLessThanOrEqual(width);
				expect(b.y + b.height, name).toBeLessThanOrEqual(height);
			}
		});
	}

	test("the scrolling part of each region is the one the table names", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+I`);
		await page.keyboard.press(`${MOD}+J`);
		const scrollers = await page.evaluate(() => {
			const out: Record<string, string[]> = {};
			for (const el of document.querySelectorAll<HTMLElement>(
				"[data-region]",
			)) {
				const name = el.dataset.region as string;
				out[name] = [];
				for (const child of [el, ...el.querySelectorAll<HTMLElement>("*")]) {
					// What is in a region inside this one (the inspector, in the viewer's body) is that region's.
					if (child.closest("[data-region]") !== el) continue;
					const overflow = getComputedStyle(child).overflowY;
					if (
						(overflow === "auto" || overflow === "scroll") &&
						child.scrollHeight > child.clientHeight
					)
						out[name].push(
							child.dataset.viewerScroll !== undefined
								? "viewer body"
								: child.dataset.regionBody !== undefined
									? "body"
									: "other",
						);
				}
			}
			return out;
		});
		// The sidebar's list, the viewer's body, the inspector's body, the dock's body, the agent panel's turns; none else.
		expect(scrollers.titlerow).toEqual([]);
		expect(scrollers.sidebar).toHaveLength(1);
		expect(scrollers.canvas).toHaveLength(1);
		expect(scrollers.inspector).toHaveLength(1);
		expect(scrollers.dock).toHaveLength(1);
		expect(scrollers.agent).toHaveLength(1);
	});
});

test.describe("a region with no view", () => {
	const all = ["sidebar", "inspector", "dock", "agent"] as const;
	for (const missing of all) {
		test(`without a ${missing} view it takes no room, has no toggle, and the sums hold`, async ({
			page,
		}) => {
			const hosted = all.filter((r) => r !== missing);
			await openShell(page, { width: 1360, height: 860, hosted: [...hosted] });
			await expect(toggle(page, missing)).toHaveCount(0);
			for (const r of hosted) await expect(toggle(page, r)).toBeVisible();
			expect(await box(page, missing)).toBeNull();
			if (missing === "sidebar")
				expect(await widthOf(page, "canvas")).toBe(1360 - 400);
			if (missing === "agent")
				expect(await widthOf(page, "canvas")).toBe(1360 - 264);
			if (missing === "inspector" || missing === "dock")
				expect(await widthOf(page, "canvas")).toBe(696);
			// The key does nothing either.
			const key = { sidebar: "B", inspector: "I", dock: "J", agent: "Shift+A" }[
				missing
			];
			// The answers of a request wait a second, and say so: that is over when the two readings are taken.
			await expect(page.locator("[data-settling]")).toHaveCount(0);
			const before = await page.evaluate(
				() => document.querySelector("[data-shell]")?.outerHTML.length,
			);
			await page.keyboard.press(`${MOD}+${key}`);
			await page.waitForTimeout(100);
			expect(
				await page.evaluate(
					() => document.querySelector("[data-shell]")?.outerHTML.length,
				),
			).toBe(before);
			expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
		});
	}

	test("with no view at all the canvas has the whole window", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860, hosted: [] });
		for (const name of ["sidebar", "inspector", "dock", "agent"] as const)
			expect(await box(page, name), name).toBeNull();
		expect(await widthOf(page, "canvas")).toBe(1360);
		expect(await heightOf(page, "canvas")).toBe(860);
		for (const name of ["sidebar", "dock", "inspector", "agent"] as const)
			await expect(toggle(page, name)).toHaveCount(0);
	});

	test("a view registered or taken away while the page runs adds or removes the region", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		expect(await widthOf(page, "agent")).toBe(400);
		await page.evaluate(() => window.shellDev?.hide("agent"));
		await expect(region(page, "agent")).toHaveCount(0);
		await expect(toggle(page, "agent")).toHaveCount(0);
		expect(await widthOf(page, "canvas")).toBe(1360 - 264);
		await page.evaluate(() => window.shellDev?.show("agent"));
		await expect(region(page, "agent")).toBeVisible();
		expect(await widthOf(page, "canvas")).toBe(696);
	});
});

test.describe("what the frame exposes to what it hosts", () => {
	for (const [height, short] of [
		[480, false],
		[479, true],
	] as const) {
		test(`the agent panel is ${short ? "" : "not "}short at a window ${height} high`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height, agent: "working" });
			expect(await heightOf(page, "agent")).toBe(height);
			if (short)
				await expect(region(page, "agent")).toHaveAttribute(
					"data-short",
					"true",
				);
			else
				await expect(region(page, "agent")).not.toHaveAttribute(
					"data-short",
					/.*/,
				);
			await expect(page.locator("[data-shell]")).toHaveCSS(
				"--shell-agent-height",
				`${height}px`,
			);
			// The panel's view is told: a short one scrolls as one.
			await expect(
				page.locator("[data-slot=conversation][data-one]"),
			).toHaveCount(short ? 1 : 0);
		});
	}
	for (const [height, short] of [
		[360, false],
		[359, true],
	] as const) {
		test(`the canvas is ${short ? "" : "not "}short at a window ${height} high`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height });
			expect(await heightOf(page, "canvas")).toBe(height);
			if (short)
				await expect(region(page, "canvas")).toHaveAttribute(
					"data-short",
					"true",
				);
			else
				await expect(region(page, "canvas")).not.toHaveAttribute(
					"data-short",
					/.*/,
				);
			await expect(page.locator("[data-shell]")).toHaveCSS(
				"--shell-canvas-height",
				`${height}px`,
			);
		});
	}

	test("the band and the main region are on the frame", async ({ page }) => {
		await openShell(page, { width: 800, height: 700 });
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-band",
			"narrow",
		);
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-main",
			"canvas",
		);
	});
});

test.describe("the page's options each change the page", () => {
	// `openShell` also asks the page whether each option it sent took effect; these say so in the open, one by one.
	test("what the window tells: the agent, the jobs, No limits, the notice and the window's buttons", async ({
		page,
	}) => {
		const said = () =>
			page.evaluate(() =>
				["agent-state", "running-jobs", "no-limits", "shell-notice"].map(
					(slot) =>
						document.querySelector<HTMLElement>(`[data-slot=${slot}]`)
							?.textContent ?? null,
				),
			);
		const closed = { [layoutKey("alpha")]: { version: 1, agentOpen: false } };
		await openShell(page, { width: 1360, height: 860, stored: closed });
		expect(await said()).toEqual(["Agent needs you", "2 jobs", null, ""]);
		await openShell(page, {
			width: 1360,
			height: 860,
			agent: "idle",
			jobs: 0,
			limits: "none",
			notice: "service",
			buttons: "none",
		});
		expect(await said()).toEqual([
			null,
			null,
			"No limits",
			expect.stringMatching(/^Studio's service stopped\..+ Restart$/),
		]);
	});

	test("the project, the hosted regions, the canvas and the theme are each read", async ({
		page,
	}) => {
		await openShell(page, {
			width: 1360,
			height: 860,
			project: "beta",
			hosted: ["sidebar", "agent"],
			holds: "start",
			theme: "light",
		});
		await expect(
			page.getByRole("button", { name: "Project Stand-in beta" }),
		).toBeVisible();
		await expect(region(page, "dock")).toHaveCount(0);
		await expect(region(page, "sidebar")).toHaveCount(1);
		await expect(page.getByText("Stand-in Start")).toBeVisible();
		await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	});

	test("an option the page does not have is an error in its console, not a quiet default", async ({
		page,
	}) => {
		const errors: string[] = [];
		page.on("console", (message) => {
			if (message.type() === "error") errors.push(message.text());
		});
		await page.setViewportSize({ width: 1360, height: 860 });
		await page.goto("/?shell&agnet=left&agent=up");
		await expect(page.locator("[data-shell]")).toBeVisible();
		expect(errors.join("\n")).toContain('no option "agnet"');
		expect(errors.join("\n")).toContain('"agent" cannot be "up"');
	});
});
