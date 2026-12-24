// The frame of the workspace shell at /?shell: the five windows of docs/design/design-system.md section 4, the regions on
// their grounds and surfaces with their hairlines, a window that never scrolls, regions that have no view, and the heights
// the frame exposes to what it hosts.
import { expect, type Page, test } from "@playwright/test";
import {
	box,
	DEV,
	divider,
	FIVE_WINDOWS,
	heightOf,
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
	pseudo?: "::before",
) =>
	region(page, name)
		.first()
		.evaluate(
			(el, [p, pseudo]) =>
				getComputedStyle(el, pseudo || null).getPropertyValue(p),
			[property, pseudo ?? ""] as const,
		);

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
			expect(await heightOf(page, "topbar")).toBe(40);
			expect(await heightOf(page, "status")).toBe(24);
			expect(await widthOf(page, "rail")).toBe(48);
			const [sidebar, agent] = [
				await widthOf(page, "sidebar"),
				await widthOf(page, "agent"),
			];
			if (w.band === "wide") {
				expect(sidebar).toBe(248);
				expect(agent).toBe(400);
				expect(48 + sidebar + w.canvas + agent).toBe(w.width);
			} else if (w.band === "medium") {
				// The sidebar is a sheet, closed; the agent panel gives way to what is left.
				expect(sidebar).toBe(0);
				expect(agent).toBe(w.width - 48 - w.canvas);
				expect(agent).toBe(w.width === 960 ? 400 : 372);
			} else {
				// One main region at a time: the agent panel is kept, not drawn.
				expect(sidebar).toBe(0);
				expect(agent).toBe(0);
				expect(48 + w.canvas).toBe(w.width);
			}
			// The column's height: the window less the top bar and the status bar.
			expect(await heightOf(page, "canvas")).toBe(w.height - 40 - 24);
			if (w.width === 900) expect(await heightOf(page, "agent")).toBe(576);
		});
	}

	// With the default sizes: the inspector's width and what the viewer keeps.
	for (const [width, height, wide, viewer] of [
		[1360, 860, 300, 364],
		[1280, 800, 300, 284],
		[960, 1080, 260, 252],
		[900, 640, 260, 220],
	])
		test(`at ${width} × ${height} the inspector stands beside the viewer, below its toolbar, and nothing is covered`, async ({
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
		await openShell(page, { width: 1360, height: 860 });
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

test.describe("grounds, surfaces and hairlines", () => {
	for (const theme of THEMES) {
		test(`${theme} theme: the ground behind the top bar, rail, sidebar and status bar; the surface behind the rest`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860, theme });
			// Open the regions that are closed by default, so that all eight are drawn.
			await page.keyboard.press(`${MOD}+I`);
			await page.keyboard.press(`${MOD}+J`);
			for (const name of [
				"topbar",
				"rail",
				"sidebar",
				"canvas",
				"inspector",
				"dock",
				"agent",
				"status",
			] as const)
				await expect(region(page, name)).toBeVisible();
			const ground = await tokenColour(page, "--ink");
			const surface = await tokenColour(page, "--ink-2");
			expect(ground).not.toBe(surface);
			for (const name of ["topbar", "rail", "sidebar", "status"] as const)
				expect(await style(page, name, "background-color"), name).toBe(ground);
			for (const name of ["canvas", "inspector", "dock", "agent"] as const)
				expect(await style(page, name, "background-color"), name).toBe(surface);
			// Flat: no radius, no shadow on a docked region.
			for (const name of [
				"topbar",
				"rail",
				"sidebar",
				"canvas",
				"inspector",
				"dock",
				"agent",
				"status",
			] as const) {
				expect(await style(page, name, "border-top-left-radius"), name).toBe(
					"0px",
				);
				expect(await style(page, name, "box-shadow"), name).toBe("none");
			}
		});

		test(`${theme} theme: one 1 px hairline, in the line colour, between neighbours`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860, theme });
			await page.keyboard.press(`${MOD}+I`);
			await page.keyboard.press(`${MOD}+J`);
			const line = await tokenColour(page, "--line", "border-color");
			const edges: [Parameters<typeof region>[1], string][] = [
				["topbar", "bottom"],
				["status", "top"],
				["rail", "right"],
				["sidebar", "right"],
				["agent", "left"],
				["inspector", "left"],
				["dock", "top"],
			];
			for (const [name, side] of edges) {
				// The status bar's is drawn over the bar, whose 24 px are its items'.
				const over = name === "status" ? "::before" : undefined;
				expect(
					await style(page, name, `border-${side}-width`, over),
					`${name} ${side}`,
				).toBe("1px");
				expect(
					await style(page, name, `border-${side}-color`, over),
					`${name} ${side}`,
				).toBe(line);
				expect(
					await style(page, name, `border-${side}-style`, over),
					`${name} ${side}`,
				).toBe("solid");
			}
			// No region draws a second line on the same edge or on an edge that has no neighbour.
			expect(await style(page, "sidebar", "border-left-width")).toBe("0px");
			expect(await style(page, "agent", "border-right-width")).toBe("0px");
		});
	}
});

test.describe("rules run to the region's edge", () => {
	/**
	 * Every rule inside a region: an element with a border on its top or bottom and none on its sides (a button has all four),
	 * measured against the region's own inner edges, and what is not in it: the controls keep 12 px from a divider, the rules do not.
	 */
	async function rules(page: Page) {
		return page.evaluate(() => {
			const out: {
				owner: string;
				rule: string;
				left: number;
				right: number;
			}[] = [];
			for (const owner of document.querySelectorAll<HTMLElement>(
				"[data-region]",
			)) {
				if (owner.closest("[hidden]") || owner.getClientRects().length === 0)
					continue;
				const o = owner.getBoundingClientRect();
				const cs = getComputedStyle(owner);
				const left = o.left + Number.parseFloat(cs.borderLeftWidth);
				const right = o.right - Number.parseFloat(cs.borderRightWidth);
				for (const el of owner.querySelectorAll<HTMLElement>("*")) {
					// A region inside this one (the inspector in the canvas) has its own edges.
					if (el.closest("[data-region]") !== owner) continue;
					const r = el.getBoundingClientRect();
					if (r.width === 0 || r.height === 0) continue;
					const s = getComputedStyle(el);
					const has = (side: string) =>
						Number.parseFloat(s.getPropertyValue(`border-${side}-width`)) > 0 &&
						s.getPropertyValue(`border-${side}-style`) !== "none";
					if (!(has("top") || has("bottom")) || has("left") || has("right"))
						continue;
					out.push({
						owner: owner.dataset.region ?? "",
						rule: `${el.tagName.toLowerCase()} ${(el.getAttribute("aria-label") ?? el.getAttribute("data-slot") ?? el.textContent ?? "").slice(0, 24)}`,
						left: Math.round((r.left - left) * 100) / 100,
						right: Math.round((right - r.right) * 100) / 100,
					});
				}
			}
			return out;
		});
	}

	const open = async (
		page: Page,
		width: number,
		height: number,
		more: { agent?: "left" } = {},
	) => {
		await openShell(page, { width, height, ...more });
		if (await toggle(page, "inspector").isVisible())
			await toggle(page, "inspector").click();
		if (await toggle(page, "dock").isVisible())
			await toggle(page, "dock").click();
		await settle(page);
	};

	for (const [width, height, owners, more] of [
		// Everything docked: the header of the sidebar, the agent panel, the inspector and the dock, the viewer's toolbar and
		// selection bar, and the agent's composer.
		[1360, 860, ["sidebar", "agent", "canvas", "dock", "inspector"], {}],
		// The inspector in a narrower canvas.
		[1280, 800, ["sidebar", "agent", "canvas", "dock", "inspector"], {}],
		// The sheets of the medium layout.
		[900, 640, ["agent", "canvas", "dock"], {}],
		// Each again with the agent panel on the left of the sidebar and the canvas.
		[
			1360,
			860,
			["sidebar", "agent", "canvas", "dock", "inspector"],
			{ agent: "left" },
		],
		[
			1280,
			800,
			["sidebar", "agent", "canvas", "dock", "inspector"],
			{ agent: "left" },
		],
		[900, 640, ["agent", "canvas", "dock"], { agent: "left" }],
	] as const) {
		test(`every rule is as wide as its region at ${width} × ${height}${"agent" in more ? ", the agent panel on the left" : ""}`, async ({
			page,
		}) => {
			await open(page, width, height, more);
			const found = await rules(page);
			// It must have found the rules it is about.
			for (const owner of owners)
				expect(
					found.filter((r) => r.owner === owner).length,
					owner,
				).toBeGreaterThan(0);
			expect(found.length).toBeGreaterThanOrEqual(6);
			for (const r of found) {
				expect(Math.abs(r.left), `${r.owner}: ${r.rule}, left`).toBeLessThan(
					0.51,
				);
				expect(Math.abs(r.right), `${r.owner}: ${r.rule}, right`).toBeLessThan(
					0.51,
				);
			}
		});
	}

	test("a sheet's rules run to its edges too", async ({ page }) => {
		await openShell(page, { width: 780, height: 700 });
		await toggle(page, "sidebar").click();
		await settle(page);
		const found = (await rules(page)).filter((r) => r.owner === "sidebar");
		expect(found.length).toBeGreaterThan(0);
		for (const r of found)
			expect(Math.abs(r.left) + Math.abs(r.right)).toBeLessThan(1);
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
				"topbar",
				"rail",
				"sidebar",
				"canvas",
				"inspector",
				"dock",
				"agent",
				"status",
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
		expect(scrollers.topbar).toEqual([]);
		expect(scrollers.rail).toEqual([]);
		expect(scrollers.status).toEqual([]);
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
			if (missing === "sidebar") {
				expect(await widthOf(page, "rail")).toBe(0);
				expect(await widthOf(page, "canvas")).toBe(1360 - 400);
			}
			if (missing === "agent")
				expect(await widthOf(page, "canvas")).toBe(1360 - 48 - 248);
			if (missing === "inspector" || missing === "dock")
				expect(await widthOf(page, "canvas")).toBe(664);
			// The key does nothing either.
			const key = { sidebar: "B", inspector: "I", dock: "J", agent: "Shift+A" }[
				missing
			];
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

	test("with no view at all the canvas has the whole window between the bars", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860, hosted: [] });
		for (const name of [
			"sidebar",
			"rail",
			"inspector",
			"dock",
			"agent",
		] as const)
			expect(await box(page, name), name).toBeNull();
		expect(await widthOf(page, "canvas")).toBe(1360);
		expect(await heightOf(page, "canvas")).toBe(860 - 64);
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
		expect(await widthOf(page, "canvas")).toBe(1360 - 48 - 248);
		await page.evaluate(() => window.shellDev?.show("agent"));
		await expect(region(page, "agent")).toBeVisible();
		expect(await widthOf(page, "canvas")).toBe(664);
	});
});

test.describe("what the frame exposes to what it hosts", () => {
	for (const [height, short] of [
		[544, false],
		[543, true],
	] as const) {
		test(`the agent panel is ${short ? "" : "not "}short at a window ${height} high`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height });
			// The panel's height is the window less the two bars: 480 is where it turns short.
			expect(await heightOf(page, "agent")).toBe(height - 64);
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
				`${height - 64}px`,
			);
			await expect(page.locator('[data-stand-in="Agent panel"]')).toContainText(
				short ? "short" : "tall",
			);
		});
	}
	for (const [height, short] of [
		[424, false],
		[423, true],
	] as const) {
		test(`the canvas is ${short ? "" : "not "}short at a window ${height} high`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height });
			expect(await heightOf(page, "canvas")).toBe(height - 64);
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
				`${height - 64}px`,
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
	// `openShell` also asks the page whether each option it sent took effect; these say so in the open, one by one, and for the
	// agent panel on the left they say where it is.
	test("the agent panel on the left is left of the sidebar and the canvas, and the right is the default", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860, agent: "left" });
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-agent-side",
			"left",
		);
		const agent = await box(page, "agent");
		const sidebar = await box(page, "sidebar");
		const canvas = await box(page, "canvas");
		expect((agent?.x ?? 0) + (agent?.width ?? 0)).toBeLessThanOrEqual(
			sidebar?.x ?? 0,
		);
		expect((sidebar?.x ?? 0) + (sidebar?.width ?? 0)).toBeLessThanOrEqual(
			(canvas?.x ?? 0) + 1,
		);
		await openShell(page, { width: 1360, height: 860 });
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-agent-side",
			"right",
		);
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
			page.getByRole("button", { name: "Project beta" }),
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
		expect(errors.join("\n")).toContain('no agent side "up"');
	});
});
