// The dividers of the workspace shell (docs/design/design-system.md, section 4, "Rules"): dragging without animation, a
// double click for the default, the arrow keys by 16 px, Home and End, the Resize group of the header's menu, the grab area, the distance
// round it, and each divider as a focus stop with a role, an orientation, a value, limits and a name.
import { expect, type Page, test } from "@playwright/test";
import { DEFAULT_LAYOUT, shownLayout } from "../src/workspace/layout";
import {
	box,
	DEV,
	divider,
	layoutKey,
	MOD,
	openShell,
	region,
	resizeTo,
	settle,
	storedLayout,
	toggle,
	widthOf,
} from "./shell-page";

test.use({ baseURL: DEV });

const ALL = { sidebar: true, inspector: true, dock: true, agent: true };

/** What the model says the layout is, for the stored values a test gave the page. */
const model = (
	width: number,
	height: number,
	stored: Partial<typeof DEFAULT_LAYOUT> = {},
) =>
	shownLayout(
		{ width, height },
		{ ...DEFAULT_LAYOUT, inspectorOpen: true, dockOpen: true, ...stored },
		ALL,
	);

const WINDOW = { width: 1360, height: 860 };

/** Open the frame with the inspector and the lower panel open, so that all four dividers are drawn. */
async function openAll(page: Page, size = WINDOW) {
	await openShell(page, size);
	await page.keyboard.press(`${MOD}+I`);
	await page.keyboard.press(`${MOD}+J`);
	await expect(divider(page, "inspector")).toBeVisible();
	await expect(divider(page, "dock")).toBeVisible();
	await settle(page);
}

const DIVIDERS = [
	{
		name: "sidebar",
		label: "Sidebar width",
		orientation: "vertical",
		region: "sidebar",
		def: 264,
		min: 200,
		// The key that moves the line towards the region's growing side.
		grow: "ArrowRight",
		shrink: "ArrowLeft",
	},
	{
		name: "agent",
		label: "Agent panel width",
		orientation: "vertical",
		region: "agent",
		def: 400,
		min: 340,
		grow: "ArrowLeft",
		shrink: "ArrowRight",
	},
	{
		name: "inspector",
		label: "Inspector width",
		orientation: "vertical",
		region: "inspector",
		def: 300,
		min: 260,
		grow: "ArrowLeft",
		shrink: "ArrowRight",
	},
	{
		name: "dock",
		label: "Lower panel height",
		orientation: "horizontal",
		region: "dock",
		def: 240,
		min: 120,
		grow: "ArrowUp",
		shrink: "ArrowDown",
	},
] as const;

const sizeOf = async (page: Page, d: (typeof DIVIDERS)[number]) => {
	const b = await box(page, d.region);
	return d.orientation === "vertical" ? b?.width : b?.height;
};

/** The size a divider's region has had stored for it. */
const storedSize = async (page: Page, d: (typeof DIVIDERS)[number]) => {
	const s = await storedLayout(page);
	return s?.[
		{
			sidebar: "sidebarWidth",
			agent: "agentWidth",
			inspector: "inspectorWidth",
			dock: "dockHeight",
		}[d.name]
	];
};

const centre = async (page: Page, d: (typeof DIVIDERS)[number]) => {
	const b = await divider(page, d.name).boundingBox();
	if (!b) throw new Error(`${d.name} divider is not drawn`);
	return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b };
};

test.describe("each divider is a focus stop with a role, an orientation, a value, limits and a name", () => {
	for (const d of DIVIDERS) {
		test(`${d.name}: a separator named "${d.label}"`, async ({ page }) => {
			await openAll(page);
			const el = divider(page, d.name);
			const shown = model(1360, 860);
			const limits = shown[d.name as "sidebar"].limits;
			await expect(el).toHaveAttribute("role", "separator");
			await expect(el).toHaveAttribute("aria-orientation", d.orientation);
			await expect(el).toHaveAttribute("aria-label", d.label);
			await expect(el).toHaveAttribute("aria-valuenow", String(d.def));
			await expect(el).toHaveAttribute("aria-valuemin", String(limits.min));
			await expect(el).toHaveAttribute("aria-valuemax", String(limits.max));
			expect(limits.min).toBe(d.min);
			await expect(el).toHaveAttribute("tabindex", "0");
			await expect(page.getByRole("separator", { name: d.label })).toHaveCount(
				1,
			);
			// It has the size that it says.
			expect(await sizeOf(page, d)).toBe(d.def);
		});
	}

	test("Tab reaches all four, each between its two regions", async ({
		page,
	}) => {
		await openAll(page);
		const seen: string[] = [];
		await toggle(page, "sidebar").focus();
		// Walk the page with Tab and record what is focused, in the region it is in.
		for (let i = 0; i < 300 && !seen.includes("agent"); i++) {
			await page.keyboard.press("Tab");
			const at = await page.evaluate(() => {
				const el = document.activeElement as HTMLElement | null;
				if (!el || el === document.body) return null;
				const r =
					el.closest<HTMLElement>("[data-region]")?.dataset.region ?? "?";
				return el.getAttribute("role") === "separator"
					? `divider:${el.getAttribute("aria-label")}`
					: r;
			});
			if (at) seen.push(at);
		}
		const order = seen.filter(
			(x, i) => x.startsWith("divider:") && seen.indexOf(x) === i,
		);
		expect(order).toEqual([
			"divider:Sidebar width",
			"divider:Inspector width",
			"divider:Lower panel height",
			"divider:Agent panel width",
		]);
		// The sidebar's divider comes after the sidebar and before the canvas; the agent's before the agent's own controls.
		const at = (x: string) => seen.indexOf(x);
		expect(seen.indexOf("sidebar")).toBeLessThan(at("divider:Sidebar width"));
		expect(at("divider:Sidebar width")).toBeLessThan(seen.indexOf("canvas"));
		expect(at("divider:Agent panel width")).toBeLessThan(seen.indexOf("agent"));
		expect(at("divider:Lower panel height")).toBeLessThan(seen.indexOf("dock"));
	});

	test("a focused divider shows its ring", async ({ page }) => {
		await openAll(page);
		await divider(page, "sidebar").focus();
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		await expect(divider(page, "sidebar")).toBeFocused();
		const outline = await divider(page, "sidebar").evaluate((el) => {
			const s = getComputedStyle(el);
			return [s.outlineStyle, s.outlineWidth];
		});
		expect(outline[0]).toBe("solid");
		expect(outline[1]).not.toBe("0px");
	});
});

test.describe("dragging", () => {
	for (const d of DIVIDERS) {
		test(`${d.name}: the pointer resizes without animation and the size is kept`, async ({
			page,
		}) => {
			await openAll(page);
			const c = await centre(page, d);
			const vertical = d.orientation === "vertical";
			// Towards the growing side: the sidebar to the right, the others to the left and the lower panel up.
			const sign = d.name === "sidebar" ? 1 : -1;
			const move = 24;
			await page.mouse.move(c.x, c.y);
			await page.mouse.down();
			await page.mouse.move(
				vertical ? c.x + sign * move : c.x,
				vertical ? c.y : c.y + sign * move,
				{ steps: 4 },
			);
			// The next frame already has the size: nothing that moves or changes size takes its time over it. What only changes its
			// colour may, as the answers of a request do when they can be pressed: they have nothing to do with the divider.
			await page.evaluate(
				() => new Promise((r) => requestAnimationFrame(() => r(null))),
			);
			expect(await sizeOf(page, d)).toBe(d.def + move);
			expect(
				await page.evaluate(() =>
					document
						.getAnimations()
						.map((a) =>
							a instanceof CSSTransition
								? a.transitionProperty
								: a.id || "keyframes",
						)
						.filter((what) => !/color$|^(box-shadow|fill|stroke)$/.test(what)),
				),
			).toEqual([]);
			expect(
				await region(page, d.region as "sidebar")
					.first()
					.evaluate((el) => getComputedStyle(el).transitionDuration),
			).toBe("0s");
			await expect(divider(page, d.name)).toHaveAttribute(
				"data-dragging",
				"true",
			);
			await page.mouse.up();
			await expect(divider(page, d.name)).not.toHaveAttribute(
				"data-dragging",
				/.*/,
			);
			expect(await sizeOf(page, d)).toBe(d.def + move);
			await expect(divider(page, d.name)).toHaveAttribute(
				"aria-valuenow",
				String(d.def + move),
			);
			expect(await storedSize(page, d)).toBe(d.def + move);
			// After a reload the size is where it was left.
			await page.reload();
			await expect(region(page, "canvas")).toBeVisible();
			expect(await sizeOf(page, d)).toBe(d.def + move);
		});

		test(`${d.name}: a drag past the limits stops at them`, async ({
			page,
		}) => {
			await openAll(page);
			const c = await centre(page, d);
			const vertical = d.orientation === "vertical";
			const sign = d.name === "sidebar" ? 1 : -1;
			const limits = model(1360, 860)[d.name as "sidebar"].limits;
			await page.mouse.move(c.x, c.y);
			await page.mouse.down();
			await page.mouse.move(
				vertical ? c.x + sign * 900 : c.x,
				vertical ? c.y : c.y + sign * 900,
				{ steps: 6 },
			);
			await page.mouse.up();
			expect(await sizeOf(page, d)).toBe(limits.max);
			const c2 = await centre(page, d);
			await page.mouse.move(c2.x, c2.y);
			await page.mouse.down();
			await page.mouse.move(
				vertical ? c2.x - sign * 900 : c2.x,
				vertical ? c2.y : c2.y - sign * 900,
				{ steps: 6 },
			);
			await page.mouse.up();
			expect(await sizeOf(page, d)).toBe(d.min);
			expect(await storedSize(page, d)).toBe(d.min);
		});

		test(`${d.name}: a double click restores the default`, async ({ page }) => {
			await openAll(page);
			await divider(page, d.name).focus();
			await page.keyboard.press("Home");
			expect(await sizeOf(page, d)).toBe(d.min);
			await divider(page, d.name).dblclick();
			expect(await sizeOf(page, d)).toBe(d.def);
			expect(await storedSize(page, d)).toBe(d.def);
		});

		test(`${d.name}: the arrow keys move it 16 px, Home and End go to the limits`, async ({
			page,
		}) => {
			await openAll(page);
			const limits = model(1360, 860)[d.name as "sidebar"].limits;
			const el = divider(page, d.name);
			await el.focus();
			await page.keyboard.press(d.grow);
			expect(await sizeOf(page, d)).toBe(d.def + 16);
			await page.keyboard.press(d.grow);
			expect(await sizeOf(page, d)).toBe(d.def + 32);
			await page.keyboard.press(d.shrink);
			await page.keyboard.press(d.shrink);
			await page.keyboard.press(d.shrink);
			expect(await sizeOf(page, d)).toBe(d.def - 16);
			await expect(el).toHaveAttribute("aria-valuenow", String(d.def - 16));
			// The keys across the axis do nothing.
			const across = d.orientation === "vertical" ? "ArrowDown" : "ArrowRight";
			await page.keyboard.press(across);
			expect(await sizeOf(page, d)).toBe(d.def - 16);
			await page.keyboard.press("Home");
			expect(await sizeOf(page, d)).toBe(limits.min);
			await expect(el).toHaveAttribute("aria-valuenow", String(limits.min));
			await page.keyboard.press("End");
			expect(await sizeOf(page, d)).toBe(limits.max);
			await expect(el).toHaveAttribute("aria-valuenow", String(limits.max));
			// The keys stop at the limits.
			await page.keyboard.press(d.grow);
			expect(await sizeOf(page, d)).toBe(limits.max);
			await expect(el).toBeFocused();
			expect(await storedSize(page, d)).toBe(limits.max);
		});
	}
});

test.describe("what the person set, and what the window shows", () => {
	test("a drag in a squeezed window starts from the size shown: 10 px moves the line 10 px either way, and widening the window does not jump back to the old size", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const d = DIVIDERS[0];
		// The sidebar as wide as it goes (400), then a window that takes 78 px of it.
		await divider(page, "sidebar").focus();
		await page.keyboard.press("End");
		await resizeTo(page, 1202, 860);
		expect(await widthOf(page, "sidebar")).toBe(322);
		expect(await storedSize(page, d)).toBe(400);
		const drag = async (dx: number) => {
			const c = await centre(page, d);
			await page.mouse.move(c.x, c.y);
			await page.mouse.down();
			await page.mouse.move(c.x + dx, c.y, { steps: 3 });
			await page.mouse.up();
			return (await centre(page, d)).x - c.x;
		};
		// 10 px to the left: the sidebar is 10 px narrower, the line is where the pointer left it, and that is stored.
		expect(await drag(-10)).toBe(-10);
		expect(await widthOf(page, "sidebar")).toBe(312);
		expect(await storedSize(page, d)).toBe(312);
		// The 10 px the window had taken are the canvas's to give now: 10 px to the right is 10 px wider.
		expect(await drag(10)).toBe(10);
		expect(await widthOf(page, "sidebar")).toBe(322);
		expect(await storedSize(page, d)).toBe(322);
		expect(await drag(-30)).toBe(-30);
		expect(await widthOf(page, "sidebar")).toBe(292);
		// The window grows: what the person left, and not the 400 that was stored before.
		await resizeTo(page, 1500, 860);
		expect(await widthOf(page, "sidebar")).toBe(292);
		// The window alone changes nothing that is stored.
		await resizeTo(page, 1202, 860);
		await resizeTo(page, 1500, 860);
		expect(await storedSize(page, d)).toBe(292);
	});

	test("a window that gives the region nothing: a drag towards smaller moves the line, and a drag towards bigger stops at what the window shows", async ({
		page,
	}) => {
		// 870 wide: the agent panel is stored at 400 and shows 390, which is as much as the canvas's 480 allows.
		await openShell(page, { width: 870, height: 640 });
		expect(await widthOf(page, "agent")).toBe(390);
		const d = DIVIDERS[1];
		const c = await centre(page, d);
		await page.mouse.move(c.x, c.y);
		await page.mouse.down();
		await page.mouse.move(c.x - 20, c.y, { steps: 3 });
		await page.mouse.up();
		expect(await widthOf(page, "agent")).toBe(390);
		expect(await widthOf(page, "canvas")).toBe(480);
		// It changed nothing, so the 400 stays, for a wider window.
		expect((await storedSize(page, d)) ?? 400).toBe(400);
		const c2 = await centre(page, d);
		await page.mouse.move(c2.x, c2.y);
		await page.mouse.down();
		await page.mouse.move(c2.x + 10, c2.y, { steps: 3 });
		await page.mouse.up();
		expect(await widthOf(page, "agent")).toBe(380);
		expect((await centre(page, d)).x - c2.x).toBe(10);
		await resizeTo(page, 1100, 700);
		expect(await widthOf(page, "agent")).toBe(380);
	});

	test("the sidebar gives way first and the agent panel second, and both come back", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		// The sidebar as wide as it goes (400), the agent panel at its default (400): 400 + 480 + 400 fits 1360.
		await divider(page, "sidebar").focus();
		await page.keyboard.press("End");
		expect(await widthOf(page, "sidebar")).toBe(400);
		expect(await widthOf(page, "agent")).toBe(400);
		// A narrower window takes from the sidebar and leaves the agent panel and the canvas's 480.
		await resizeTo(page, 1202, 860);
		expect(await widthOf(page, "canvas")).toBe(480);
		expect(await widthOf(page, "agent")).toBe(400);
		expect(await widthOf(page, "sidebar")).toBe(1202 - 480 - 400);
		await resizeTo(page, 1180, 860);
		expect(await widthOf(page, "sidebar")).toBe(1180 - 480 - 400);
		expect(await widthOf(page, "agent")).toBe(400);
		// The sidebar was never stored narrower.
		expect((await storedLayout(page)).sidebarWidth).toBe(400);
		await resizeTo(page, 1360, 860);
		expect(await widthOf(page, "sidebar")).toBe(400);
		// Where the sidebar lies over the window (below 1180) the agent panel is next: at 868 it gives 12 px.
		await resizeTo(page, 868, 860);
		expect(await widthOf(page, "canvas")).toBe(480);
		expect(await widthOf(page, "agent")).toBe(388);
		await resizeTo(page, 1360, 860);
		expect(await widthOf(page, "agent")).toBe(400);
	});
});

test.describe("the Resize menu of a region's header", () => {
	const menus = [
		{
			name: "Sidebar menu",
			region: "sidebar",
			min: 200,
			def: 264,
			before: ["Hide sidebar"],
		},
		{
			name: "Agent panel menu",
			region: "agent",
			min: 340,
			def: 400,
			before: ["Stand-in action", "Hide agent panel"],
		},
		{
			name: "Inspector menu",
			region: "inspector",
			min: 260,
			def: 300,
			before: ["Stand-in action"],
		},
		{
			name: "Lower panel menu",
			region: "dock",
			min: 120,
			def: 240,
			before: ["Stand-in action"],
		},
	] as const;
	for (const m of menus) {
		test(`${m.region}: the one menu holds what the view adds, then Hide where the row has no close button, then Resize: three commands, each with its size`, async ({
			page,
		}) => {
			await openAll(page);
			const d = DIVIDERS.find((x) => x.region === m.region);
			if (!d) throw new Error("no such divider");
			const limits = model(1360, 860)[m.region].limits;
			const header = region(page, m.region).locator(
				"[data-slot=region-header]",
			);
			// The stand-in that adds an entry to the lower panel's menu is Jobs.
			if (m.region === "dock")
				await header.getByRole("tab", { name: "Jobs" }).click();
			// There is one menu in a header, never a second "···".
			await expect(header.getByRole("button", { name: /menu$/i })).toHaveCount(
				1,
			);
			const button = header.getByRole("button", { name: m.name });
			// With the keyboard alone.
			await button.focus();
			await page.keyboard.press("Enter");
			const menu = page.getByRole("menu", { name: m.name });
			await expect(menu).toBeVisible();
			// What the view adds, a separator, the heading, and three commands: plain items, none of them a marked choice.
			const items = menu.getByRole("menuitem");
			await expect(menu.getByRole("menuitemradio")).toHaveCount(0);
			const n = m.before.length;
			await expect(items).toHaveCount(n + 3);
			for (const [i, words] of m.before.entries())
				await expect(items.nth(i)).toContainText(words);
			await expect(menu.getByRole("separator")).toHaveCount(n);
			await expect(menu.getByText("Resize", { exact: true })).toBeVisible();
			await expect(menu.getByText("Resize…")).toHaveCount(0);
			await expect(items.nth(n)).toContainText("Minimum");
			await expect(items.nth(n + 1)).toContainText("Default");
			await expect(items.nth(n + 2)).toContainText("Maximum");
			await expect(items.nth(n)).toContainText(`${limits.min} px`);
			await expect(items.nth(n + 1)).toContainText(`${m.def} px`);
			await expect(items.nth(n + 2)).toContainText(`${limits.max} px`);
			// The region is at its default: that command is unavailable and says why; the others are not.
			await expect(items.nth(n + 1)).toHaveAttribute("aria-disabled", "true");
			await expect(items.nth(n + 1)).toContainText("Already this size");
			await expect(items.nth(n)).not.toHaveAttribute("aria-disabled", "true");
			await expect(items.nth(n + 2)).not.toHaveAttribute(
				"aria-disabled",
				"true",
			);
			// Opened with the keyboard, focus is on the first item; past what stands before Resize is Minimum.
			await expect(items.nth(0)).toBeFocused();
			for (const [i] of m.before.entries()) {
				await page.keyboard.press("ArrowDown");
				await expect(items.nth(i + 1)).toBeFocused();
			}
			await page.keyboard.press("Enter");
			await expect(menu).toBeHidden();
			expect(await sizeOf(page, d)).toBe(m.min);
			// Focus is back on the button that opened it.
			await expect(button).toBeFocused();
			// Now Minimum is the size, and Default is offered again.
			await button.click();
			await expect(items.nth(n)).toHaveAttribute("aria-disabled", "true");
			await expect(items.nth(n + 1)).not.toHaveAttribute(
				"aria-disabled",
				"true",
			);
			// An unavailable command can be reached and does nothing.
			await items.nth(n).click({ force: true });
			await expect(menu).toBeVisible();
			expect(await sizeOf(page, d)).toBe(m.min);
			await items.nth(n + 2).click();
			expect(await sizeOf(page, d)).toBe(limits.max);
			await button.click();
			await items.nth(n + 1).click();
			expect(await sizeOf(page, d)).toBe(m.def);
			expect(await storedSize(page, d)).toBe(m.def);
			// What the view added is its own: it runs, and changes no size.
			if (m.before[0] !== "Stand-in action") return;
			await button.click();
			await items.nth(0).click();
			await expect(menu).toBeHidden();
			await expect(page.locator("body")).toHaveAttribute(
				"data-stand-in-action",
				m.region,
			);
			expect(await sizeOf(page, d)).toBe(m.def);
		});
	}

	test("a sheet's menu has what the view adds and no Resize", async ({
		page,
	}) => {
		await openShell(page, { width: 720, height: 700 });
		await toggle(page, "inspector").click();
		const sheet = page.getByRole("dialog", { name: "Inspector" });
		await expect(sheet).toBeVisible();
		await settle(page);
		await sheet.getByRole("button", { name: "Inspector menu" }).click();
		const menu = page.getByRole("menu", { name: "Inspector menu" });
		await expect(menu.getByRole("menuitem")).toHaveText(["Stand-in action"]);
		await expect(menu.getByText("Resize", { exact: true })).toHaveCount(0);
		await expect(menu.getByRole("separator")).toHaveCount(0);
		// The sidebar's view adds nothing to it, so where it lies over the window it has no menu at all.
		await page.keyboard.press("Escape");
		await page.keyboard.press("Escape");
		await toggle(page, "sidebar").click();
		const project = page.getByRole("dialog", { name: "Project" });
		await expect(project).toBeVisible();
		await expect(
			project.getByRole("button", { name: "Sidebar menu" }),
		).toHaveCount(0);
	});
});

test.describe("the grab area and what is round it", () => {
	for (const d of DIVIDERS) {
		test(`${d.name}: a grab area 8 px across`, async ({ page }) => {
			await openAll(page);
			const c = await centre(page, d);
			if (d.orientation === "vertical") expect(c.box.width).toBe(8);
			else expect(c.box.height).toBe(8);
			// It is centred on the region's edge.
			const edge = await box(page, d.region);
			// On the sidebar's own edge, where the sheet begins; on the first pixel of the others, which is their hairline.
			if (d.name === "sidebar")
				expect(c.x).toBeCloseTo((edge?.x ?? 0) + (edge?.width ?? 0), 1);
			else if (d.name === "dock")
				expect(c.y).toBeCloseTo((edge?.y ?? 0) + 0.5, 1);
			else expect(c.x).toBeCloseTo((edge?.x ?? 0) + 0.5, 1);
			// A pointer 3 px off the line still takes it; 6 px off does not.
			const grabs = (dx: number) =>
				page.evaluate(
					([x, y]) =>
						document
							.elementFromPoint(x, y)
							?.closest("[data-slot=divider]")
							?.getAttribute("aria-label") ?? null,
					d.orientation === "vertical" ? [c.x + dx, c.y] : [c.x, c.y + dx],
				);
			expect(await grabs(3)).toBe(d.label);
			expect(await grabs(-3)).toBe(d.label);
			expect(await grabs(6)).not.toBe(d.label);
		});
	}
});

for (const [width, height] of [
	[1360, 860],
	[1280, 800],
	[960, 1080],
	[900, 640],
])
	test(`nothing covers a divider's grab area at ${width} × ${height}; only a sheet and its scrim do`, async ({
		page,
	}) => {
		await openAll(page, { width, height });
		const covered = () =>
			page.evaluate(() => {
				const out: string[] = [];
				let looked = 0;
				for (const el of document.querySelectorAll("[data-slot=divider]")) {
					const b = el.getBoundingClientRect();
					const across = el.getAttribute("aria-orientation") === "vertical";
					for (const along of [0.05, 0.3, 0.5, 0.7, 0.95])
						for (const at of [0.5, 2, 4, 6, 7.5]) {
							const x = across ? b.x + at : b.x + b.width * along;
							const y = across ? b.y + b.height * along : b.y + at;
							looked++;
							const top = document.elementFromPoint(x, y);
							if (!top?.closest("[data-slot=divider]"))
								out.push(
									`${el.getAttribute("aria-label")} at ${at} of 8: ${top?.outerHTML.slice(0, 60)}`,
								);
						}
				}
				return looked >= 50 ? out : [`looked at ${looked} only`];
			});
		expect(await covered()).toEqual([]);
		if (width >= 1180) return;
		await toggle(page, "sidebar").click();
		await settle(page);
		const dividers = await page.locator("[data-slot=divider]").count();
		expect(dividers).toBeGreaterThanOrEqual(2);
		expect((await covered()).length).toBe(dividers * 25);
	});

test.describe("a coarse pointer", () => {
	test.use({ hasTouch: true });
	test("the grab area is 24 px", async ({ page }) => {
		await openAll(page);
		expect(
			await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
		).toBe(true);
		for (const d of DIVIDERS) {
			const b = await divider(page, d.name).boundingBox();
			expect(d.orientation === "vertical" ? b?.width : b?.height, d.name).toBe(
				24,
			);
		}
	});
});

// Beside a vertical divider no other control sits within 12 px of its centre. The rows of a list are the exception: they reach
// to 8 px from their region's edges, and the divider lies on top of them. Above and below the lower panel's that is 4 px for a fine
// pointer, so that the rows there keep their height, and 12 px for a coarse one.
for (const pointer of ["fine", "coarse"] as const)
	test.describe(`what a ${pointer} pointer finds beside a divider`, () => {
		if (pointer === "coarse") test.use({ hasTouch: true });
		const windows = [
			[1360, 860],
			[1280, 800],
			[1180, 700],
			[1000, 700],
			[900, 640],
			[1920, 1080],
		] as const;
		// With everything open, and with the agent panel closed: the canvas and the inspector then reach the window's edge.
		for (const agent of [true, false])
			for (const [width, height] of windows) {
				test(`no other control is too near at ${width} × ${height}${agent ? "" : ", the agent panel closed"}`, async ({
					page,
				}) => {
					await openAll(page, { width, height });
					if (!agent) await page.keyboard.press(`${MOD}+Shift+A`);
					const near = await page.evaluate(
						(acrossDock) => {
							const controls = [
								...document.querySelectorAll<HTMLElement>(
									'button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [role=tab], [role=menuitem]',
								),
							].filter(
								(el) =>
									el.getClientRects().length > 0 &&
									!el.closest("[hidden]") &&
									// The turns can have focus because they scroll. They are no control: nothing in them is under the divider.
									!el.matches("[role=log]"),
							);
							const out: string[] = [];
							let rows = 0;
							for (const sep of document.querySelectorAll<HTMLElement>(
								"[data-slot=divider]",
							)) {
								const s = sep.getBoundingClientRect();
								const vertical =
									sep.getAttribute("aria-orientation") === "vertical";
								const line = vertical ? s.x + s.width / 2 : s.y + s.height / 2;
								for (const el of controls) {
									// Another divider is not a control that is in its way: the dock's line meets the others.
									if (
										el === sep ||
										sep.contains(el) ||
										el.matches("[data-slot=divider]")
									)
										continue;
									const r = el.getBoundingClientRect();
									if (r.width === 0 || r.height === 0) continue;
									// Only a control that lies alongside the divider can be near it.
									const alongside = vertical
										? r.bottom > s.top && r.top < s.bottom
										: r.right > s.left && r.left < s.right;
									if (!alongside) continue;
									const region = el.closest("[data-region]");
									// A list's row and what lies on it, a section's heading with its menu, the project's name.
									const rowOfAList =
										vertical &&
										region?.getAttribute("data-region") === "sidebar" &&
										(r.width >= region.getBoundingClientRect().width - 18 ||
											el.closest("[data-slot=sidebar-row], [data-section]"));
									// A tab, the line of an activity group, that of a turn's end and the name in a header begin as a row does, 8 px from the line, so that their words stand on the region's
									// 16 px. They are held to what a row is held to, and nothing may begin nearer.
									const begins =
										vertical &&
										r.left - line >= 8 &&
										el.matches(
											"[role=tab], [data-slot=region-header] > :first-child button, [data-slot=activity-group] > button, [data-slot=turn-summary] h4 > button",
										);
									if (rowOfAList || begins) {
										if (line < r.left - 12 || line > r.right + 12) continue;
										const y = (r.top + r.bottom) / 2;
										const inSight = document
											.elementsFromPoint((r.left + r.right) / 2, y)
											.includes(el);
										if (!inSight) continue;
										if (rowOfAList) rows++;
										// It reaches to 8 px from the edge, where the grab area ends: nothing of it is under the divider.
										if (line >= r.left && line <= r.right)
											out.push(`${el.textContent} reaches the divider`);
										for (const x of [s.left + 1, line, s.right - 1])
											if (
												!document
													.elementFromPoint(x, y)
													?.closest("[data-slot=divider]")
											)
												out.push(
													`${el.textContent} lies over the divider at ${x}`,
												);
										continue;
									}
									const [lo, hi] = vertical
										? [r.left, r.right]
										: [r.top, r.bottom];
									const distance =
										line >= lo && line <= hi
											? 0
											: Math.min(Math.abs(line - lo), Math.abs(line - hi));
									if (distance < (vertical ? 12 : acrossDock))
										out.push(
											`${sep.getAttribute("aria-label")}: ${el.tagName} ${el.getAttribute("aria-label") ?? el.textContent?.slice(0, 20)} at ${distance}`,
										);
								}
							}
							return { out, rows };
						},
						pointer === "coarse" ? 12 : 4,
					);
					expect(near.out).toEqual([]);
					// The sidebar's rows are looked at wherever it has a divider.
					if (width >= 1180) expect(near.rows).toBeGreaterThan(5);
				});
			}
	});

test("dividers are not drawn where a region is a sheet or is closed", async ({
	page,
}) => {
	await openShell(page, { width: 1000, height: 700 });
	await expect(divider(page, "sidebar")).toHaveCount(0);
	await expect(divider(page, "agent")).toBeVisible();
	await expect(divider(page, "inspector")).toHaveCount(0);
	await expect(divider(page, "dock")).toHaveCount(0);
	await resizeTo(page, 720, 700);
	await expect(page.locator("[data-slot=divider]")).toHaveCount(0);
	await toggle(page, "inspector").click();
	await expect(page.locator("[data-slot=divider]")).toHaveCount(0);
});

test.describe("a key that would change nothing that is shown changes nothing that is stored", () => {
	// 1180 × 860 with 400 and 640 stored: the sidebar is squeezed to 200, where its limits are 200 and 200.
	const squeezed = {
		[layoutKey("alpha")]: {
			version: 1,
			sidebarWidth: 400,
			agentWidth: 640,
		},
	};
	for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) {
		test(`${key} on a divider whose limits meet at what is shown leaves the stored size alone`, async ({
			page,
		}) => {
			await openShell(page, { width: 1180, height: 860, stored: squeezed });
			const sidebar = divider(page, "sidebar");
			await expect(sidebar).toHaveAttribute("aria-valuenow", "200");
			await expect(sidebar).toHaveAttribute("aria-valuemin", "200");
			await expect(sidebar).toHaveAttribute("aria-valuemax", "200");
			await sidebar.focus();
			await page.keyboard.press(key);
			expect(await widthOf(page, "sidebar")).toBe(200);
			expect((await storedLayout(page))?.sidebarWidth ?? 400).toBe(400);
			// Nothing was written for it at all.
			expect(await storedLayout(page)).toEqual(squeezed[layoutKey("alpha")]);
			// The window grows and the stored size is what comes back, as section 4 says.
			await resizeTo(page, 1920, 860);
			expect(await widthOf(page, "sidebar")).toBe(400);
		});
	}

	test("a key that does move what is shown is kept, as before", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await divider(page, "sidebar").focus();
		await page.keyboard.press("ArrowRight");
		expect(await widthOf(page, "sidebar")).toBe(280);
		expect((await storedLayout(page))?.sidebarWidth).toBe(280);
	});
});

test.describe("a divider's keys are the divider's alone", () => {
	for (const modifier of ["Control", "Alt", "Meta"] as const)
		for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"])
			test(`${modifier}+${key} does nothing`, async ({ page }) => {
				await openShell(page, { width: 1360, height: 860 });
				await divider(page, "sidebar").focus();
				await page.keyboard.down(modifier);
				await page.keyboard.press(key);
				await page.keyboard.up(modifier);
				expect(await widthOf(page, "sidebar")).toBe(264);
				expect(await storedLayout(page)).toBeNull();
			});
});

test.describe("a drag that changes nothing stores nothing", () => {
	// A window that squeezes both panels: the person set 400 and 640 in a wider one.
	const stored = {
		[layoutKey("alpha")]: {
			version: 1,
			sidebarWidth: 400,
			agentWidth: 640,
		},
	};
	for (const [name, field, was, move, back] of [
		["sidebar", "sidebarWidth", 400, 2, true],
		["sidebar", "sidebarWidth", 400, 60, false],
		["agent", "agentWidth", 640, 2, true],
		["agent", "agentWidth", 640, 60, false],
	] as const)
		test(`${name}: ${move} px ${back ? "out and back" : "wider than the window lets it be"}`, async ({
			page,
		}) => {
			await openShell(page, { width: 1180, height: 860, stored });
			const d = DIVIDERS.find((d) => d.name === name) as (typeof DIVIDERS)[0];
			const shown = await sizeOf(page, d);
			expect(shown).toBeLessThan(was);
			const c = await centre(page, d);
			const wider = name === "sidebar" ? 1 : -1;
			await page.mouse.move(c.x, c.y);
			await page.mouse.down();
			await page.mouse.move(c.x + wider * move, c.y, { steps: 3 });
			if (back) await page.mouse.move(c.x, c.y, { steps: 3 });
			await page.mouse.up();
			expect(await sizeOf(page, d)).toBe(shown);
			expect((await storedLayout(page))?.[field]).toBe(was);
			// Also once something else is stored.
			await page.keyboard.press(`${MOD}+J`);
			expect((await storedLayout(page))?.[field]).toBe(was);
		});
});

test.describe("Escape during a drag puts the size back", () => {
	for (const d of DIVIDERS)
		test(`${d.name}: on the screen and in what is stored, and the rest of the drag does nothing`, async ({
			page,
		}) => {
			await openAll(page);
			// Focus is somewhere else, in a part that Escape would close.
			const inspector = page.getByRole("button", {
				name: "Stand-in inspector control",
			});
			const c = await centre(page, d);
			const [dx, dy] = d.orientation === "vertical" ? [30, 0] : [0, 30];
			await page.mouse.move(c.x, c.y);
			await page.mouse.down();
			await page.mouse.move(c.x + dx, c.y + dy, { steps: 3 });
			expect(await sizeOf(page, d)).not.toBe(d.def);
			await inspector.focus();
			await page.keyboard.press("Escape");
			expect(await sizeOf(page, d)).toBe(d.def);
			await expect(divider(page, d.name)).not.toHaveAttribute(
				"data-dragging",
				/./,
			);
			await page.mouse.move(c.x + 2 * dx, c.y + 2 * dy, { steps: 3 });
			await page.mouse.up();
			expect(await sizeOf(page, d)).toBe(d.def);
			expect((await storedSize(page, d)) ?? d.def).toBe(d.def);
			await expect(region(page, "inspector")).toBeVisible();
		});

	test("the Escape is the drag's: no view hears it, and the next one is heard", async ({
		page,
	}) => {
		await openShell(page, { width: 1280, height: 800 });
		await page.keyboard.press(`${MOD}+I`);
		await expect(region(page, "inspector")).toBeVisible();
		const c = await centre(page, DIVIDERS[2]);
		await page.mouse.move(c.x, c.y);
		await page.mouse.down();
		await page.mouse.move(c.x - 20, c.y, { steps: 3 });
		await page.getByRole("button", { name: "Close inspector" }).focus();
		// A view may use Escape for something of its own.
		await page.evaluate(() => {
			document.addEventListener("keydown", (event) => {
				document.body.dataset.heard = event.key;
			});
		});
		await page.keyboard.press("Escape");
		await expect(region(page, "inspector")).toBeVisible();
		await expect(page.locator("body")).not.toHaveAttribute("data-heard", /./);
		await page.mouse.up();
		await page.keyboard.press("Escape");
		await expect(page.locator("body")).toHaveAttribute("data-heard", "Escape");
	});
});

test.describe("a drag that loses its divider", () => {
	test("a pointer that is taken from the divider drops the drag, too", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const d = DIVIDERS[0];
		const c = await centre(page, d);
		await page.mouse.move(c.x, c.y);
		await page.mouse.down();
		await page.mouse.move(c.x + 50, c.y, { steps: 3 });
		expect(await widthOf(page, "sidebar")).toBe(314);
		// What the system does when it takes the pointer: a gesture, a dialog of its own.
		await divider(page, "sidebar").evaluate((el) =>
			el.releasePointerCapture(1),
		);
		await page.mouse.move(c.x + 80, c.y, { steps: 3 });
		await page.mouse.up();
		expect(await widthOf(page, "sidebar")).toBe(264);
		expect((await storedLayout(page))?.sidebarWidth ?? 264).toBe(264);
	});

	test("is dropped: nothing is stored from it, and the next act does not store it either", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const d = DIVIDERS[0];
		const c = await centre(page, d);
		await page.mouse.move(c.x, c.y);
		await page.mouse.down();
		await page.mouse.move(c.x + 100, c.y, { steps: 4 });
		expect(await widthOf(page, "sidebar")).toBe(364);
		// The window changes band while the button is down: the sidebar is a sheet at 1000 and has no divider.
		await resizeTo(page, 1000, 860);
		await expect(divider(page, "sidebar")).toHaveCount(0);
		await page.mouse.up();
		expect((await storedLayout(page))?.sidebarWidth ?? 264).toBe(264);
		// Back to the wide band: what the person had before the drag.
		await resizeTo(page, 1360, 860);
		expect(await widthOf(page, "sidebar")).toBe(264);
		// The next act writes the layout, and the sidebar's width in it is the one the person had.
		await page.keyboard.press(`${MOD}+J`);
		expect((await storedLayout(page))?.sidebarWidth ?? 264).toBe(264);
		expect(await widthOf(page, "sidebar")).toBe(264);
	});

	test("a drag that ends on its divider is kept, and what was kept before a drag that was cut off stays", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const d = DIVIDERS[0];
		let c = await centre(page, d);
		await page.mouse.move(c.x, c.y);
		await page.mouse.down();
		await page.mouse.move(c.x + 40, c.y, { steps: 3 });
		await page.mouse.up();
		expect(await widthOf(page, "sidebar")).toBe(304);
		expect((await storedLayout(page))?.sidebarWidth).toBe(304);
		c = await centre(page, d);
		await page.mouse.move(c.x, c.y);
		await page.mouse.down();
		await page.mouse.move(c.x + 60, c.y, { steps: 3 });
		await resizeTo(page, 1000, 860);
		await page.mouse.up();
		await resizeTo(page, 1360, 860);
		expect(await widthOf(page, "sidebar")).toBe(304);
		expect((await storedLayout(page))?.sidebarWidth).toBe(304);
	});
});
