import { expect, test } from "@playwright/test";
import { reachesStudio, SHELL_KEYS, TOGGLE_KEYS } from "../src/workspace/keys";
import {
	BREAKPOINTS,
	DEFAULT_LAYOUT,
	f6Order,
	HEIGHTS,
	type Hosted,
	inspectorIn,
	NOTHING_HOSTED,
	nextRegion,
	normalized,
	resized,
	type ShownLayout,
	SIZES,
	type StoredLayout,
	shownLayout,
	sizeOf,
} from "../src/workspace/layout";
import { hasWords, matchOf } from "../src/workspace/matching";
import {
	layoutKey,
	readLayout,
	resetLayout,
	type StorageLike,
	writeLayout,
} from "../src/workspace/storage";

// The layout model of the workspace shell (docs/design/design-system.md, section 4). It is pure, so these tests call it
// and load nothing else: no page, no browser.

const everything: Hosted = {
	sidebar: true,
	inspector: true,
	dock: true,
	agent: true,
};
const at = (
	width: number,
	height: number,
	stored: Partial<StoredLayout> = {},
	hosted: Hosted = everything,
): ShownLayout =>
	shownLayout({ width, height }, { ...DEFAULT_LAYOUT, ...stored }, hosted);

// A storage that is a plain object, so that the module is tested without a browser.
function memory(): StorageLike & { map: Map<string, string> } {
	const map = new Map<string, string>();
	return {
		map,
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => void map.set(key, String(value)),
		removeItem: (key) => void map.delete(key),
	};
}

test.describe("the five windows of the table", () => {
	test("1360 × 860, the new default: wide, canvas 696, and the inspector stands beside 396 px of the viewer", () => {
		const shown = at(1360, 860, { inspectorOpen: true });
		expect(shown.band).toBe("wide");
		expect(shown.sidebar).toMatchObject({ placement: "docked", width: 264 });
		expect(shown.agent).toMatchObject({ placement: "docked", width: 400 });
		expect(shown.canvas.width).toBe(696);
		expect(shown.inspector).toMatchObject({
			placement: "docked",
			width: 300,
		});
		expect(shown.viewerWidth).toBe(396);
	});

	test("1280 × 800: wide, canvas 616, and the inspector stands beside 316 px of the viewer", () => {
		const shown = at(1280, 800, { inspectorOpen: true });
		expect(shown.band).toBe("wide");
		expect(shown.canvas.width).toBe(616);
		expect(shown.inspector).toMatchObject({ placement: "docked", width: 300 });
		expect(shown.viewerWidth).toBe(316);
	});

	test("960 × 1080, half of a 1920 screen: medium, the sidebar a slide-over, canvas 560, agent panel 400, and the inspector narrows to 280 beside 280 of the viewer", () => {
		const shown = at(960, 1080, { inspectorOpen: true });
		expect(shown.band).toBe("medium");
		expect(shown.sidebar.placement).toBe("sheet");
		expect(shown.sidebar.takes).toBe(0);
		expect(shown.canvas.width).toBe(560);
		expect(shown.agent).toMatchObject({ placement: "docked", width: 400 });
		expect([shown.inspector.width, shown.viewerWidth]).toEqual([280, 280]);
	});

	test("900 × 640, the version 1 default: medium, canvas 500, agent panel 400 and as high as the window, and the inspector at 260 beside 240 of the viewer", () => {
		const shown = at(900, 640, { inspectorOpen: true });
		expect(shown.band).toBe("medium");
		expect(shown.canvas.width).toBe(500);
		expect(shown.agent).toMatchObject({ width: 400, height: 640 });
		expect(shown.agent.short).toBe(false);
		expect([shown.inspector.width, shown.viewerWidth]).toEqual([260, 240]);
	});

	test("720 × 900, half of a 1440 screen: narrow, one main region at a time, canvas 720", () => {
		const shown = at(720, 900);
		expect(shown.band).toBe("narrow");
		expect(shown.canvas.width).toBe(720);
		expect(shown.main).toBe("canvas");
		expect(shown.agent.placement).toBe("closed");
		// The sidebar, the inspector and the lower panel open as sheets.
		expect(shown.sidebar.placement).toBe("sheet");
		expect(shown.inspector.placement).toBe("sheet");
		expect(shown.dock.placement).toBe("sheet");
	});
});

test.describe("the give-way order", () => {
	test("the sidebar gives way first, the agent panel second, each down to its minimum, and the canvas keeps 480", () => {
		const stored = { sidebarWidth: 400, agentWidth: 640 };
		// Room for everything: 1360 − 400 − 640 = 320 is too little for the canvas, so something must give. The sidebar
		// goes first, all the way to 200, and the agent panel then gives what is still missing.
		const tight = at(1180, 800, stored);
		expect(tight.canvas.width).toBe(SIZES.canvasMin);
		expect(tight.sidebar.takes).toBe(SIZES.sidebar.min);
		expect(tight.agent.takes).toBe(1180 - 200 - 480);
		// A window that needs less: the sidebar alone gives, and the agent panel keeps what it was given.
		const some = at(1200, 800, { sidebarWidth: 400, agentWidth: 400 });
		expect(some.canvas.width).toBe(SIZES.canvasMin);
		expect(some.agent.takes).toBe(400);
		expect(some.sidebar.takes).toBe(1200 - 400 - 480);
		expect(some.sidebar.takes).toBeGreaterThan(SIZES.sidebar.min);
	});

	test("what is stored is not changed, and comes back when the window grows", () => {
		const stored: StoredLayout = {
			...DEFAULT_LAYOUT,
			sidebarWidth: 320,
			agentWidth: 520,
		};
		const before = JSON.stringify(stored);
		const small = shownLayout({ width: 1190, height: 800 }, stored, everything);
		expect(small.sidebar.takes).toBeLessThan(320);
		expect(JSON.stringify(stored)).toBe(before);
		const big = shownLayout({ width: 1900, height: 1000 }, stored, everything);
		expect(big.sidebar.takes).toBe(320);
		expect(big.agent.takes).toBe(520);
		// Back and forth in steps gives the same sizes at the same windows, whatever came before.
		for (const width of [1900, 1200, 1500, 1200, 1900]) {
			const now = shownLayout({ width, height: 800 }, stored, everything);
			expect(now).toEqual(
				shownLayout({ width, height: 800 }, stored, everything),
			);
		}
	});

	test("the agent panel gives way in the medium layout, where the canvas would have less than 480", () => {
		expect(at(868, 700).agent.width).toBe(388);
		expect(at(868, 700).canvas.width).toBe(480);
		expect(at(868, 700, { agentWidth: 640 }).agent.width).toBe(388);
		expect(at(1100, 700, { agentWidth: 640 }).agent.width).toBe(1100 - 480);
	});

	test("in every window the canvas keeps 480 beside what is docked and no region is wider than its range or than what is stored", () => {
		const hostings: Hosted[] = [];
		for (let bits = 0; bits < 16; bits++)
			hostings.push({
				sidebar: Boolean(bits & 1),
				inspector: Boolean(bits & 2),
				dock: Boolean(bits & 4),
				agent: Boolean(bits & 8),
			});
		const storedLayouts: Partial<StoredLayout>[] = [
			{},
			{
				sidebarWidth: 400,
				agentWidth: 640,
				inspectorOpen: true,
				dockOpen: true,
			},
			{
				sidebarWidth: 200,
				agentWidth: 340,
				dockOpen: true,
				dockHeight: 900,
			},
			{ sidebarOpen: false, agentOpen: false },
			{ main: "agent", inspectorOpen: true },
		];
		// Plain loops that collect what is wrong: tens of thousands of windows are checked, and an assertion for each would
		// take minutes.
		const wrong: string[] = [];
		const check = (ok: boolean, what: string, label: string) => {
			if (!ok && wrong.length < 10) wrong.push(`${what}: ${label}`);
		};
		let windows = 0;
		for (const hosted of hostings)
			for (const stored of storedLayouts)
				for (let width = 320; width <= 2000; width += 13)
					for (const height of [256, 512, 640, 860, 1200]) {
						windows += 1;
						const shown = at(width, height, stored, hosted);
						const label = JSON.stringify({ width, height, hosted, stored });
						if (shown.band !== "narrow") {
							if (shown.sidebar.takes > 0 || shown.agent.takes > 0)
								check(
									shown.canvas.width >= SIZES.canvasMin,
									"canvas keeps 480",
									label,
								);
							// The widths of the side-by-side layouts add up to the window.
							check(
								shown.sidebar.takes + shown.canvas.width + shown.agent.takes ===
									width,
								"widths add up",
								label,
							);
						} else check(shown.canvas.width === width, "main region", label);
						for (const region of ["sidebar", "agent"] as const) {
							const r = shown[region];
							if (r.placement === "docked" && shown.band !== "narrow")
								check(
									r.width >= SIZES[region].min && r.width <= SIZES[region].max,
									`${region} in range`,
									label,
								);
						}
						check(shown.canvas.height >= 0, "height", label);
						check(shown.dock.takes <= shown.columnHeight, "dock fits", label);
					}
		expect(windows).toBeGreaterThan(50_000);
		expect(wrong).toEqual([]);
	});
});

test.describe("every boundary", () => {
	test("1180 is the first wide window and 1179 the last medium one", () => {
		expect(BREAKPOINTS.wide).toBe(1180);
		expect(at(1180, 800).band).toBe("wide");
		expect(at(1180, 800).sidebar.placement).toBe("docked");
		// At 1180 the canvas has 516 with the defaults: 264 + 516 + 400.
		expect(at(1180, 800).canvas.width).toBe(516);
		expect(at(1179, 800).band).toBe("medium");
		expect(at(1179, 800).sidebar.placement).toBe("sheet");
	});

	test("868 is the first medium window and 867 the last narrow one", () => {
		expect(BREAKPOINTS.medium).toBe(868);
		expect(at(868, 800).band).toBe("medium");
		expect(at(868, 800).agent.placement).toBe("docked");
		expect(at(867, 800).band).toBe("narrow");
		expect(at(867, 800).agent.placement).toBe("closed");
	});

	test("the agent panel is short below 480 px of height and the canvas below 360, values the frame exposes to what it hosts", () => {
		expect(HEIGHTS).toEqual({ agentShort: 480, canvasShort: 360 });
		expect(at(1360, 479).agent).toMatchObject({
			height: 479,
			short: true,
		});
		expect(at(1360, 480).agent).toMatchObject({
			height: 480,
			short: false,
		});
		expect(at(1360, 359).canvas).toMatchObject({
			height: 359,
			short: true,
		});
		expect(at(1360, 360).canvas).toMatchObject({
			height: 360,
			short: false,
		});
		// An open dock takes from the canvas and nothing else: the agent panel keeps the column's whole height.
		const docked = at(1360, 860, { dockOpen: true });
		expect(docked.canvas.height).toBe(860 - 240);
		expect(docked.agent.height).toBe(860);
		// At 900 × 590 the panel is not short; with the lower panel open the canvas is 350 high and is.
		expect(at(900, 590, { dockOpen: true }).agent.short).toBe(false);
		expect(at(900, 590, { dockOpen: true }).canvas).toMatchObject({
			height: 350,
			short: true,
		});
		// Below 868 px the title row is a row of its own and takes its 44 px from both.
		expect(at(760, 44 + 359).canvas).toMatchObject({
			height: 359,
			short: true,
		});
		expect(at(760, 44 + 480, { main: "agent" }).agent).toMatchObject({
			height: 480,
			short: false,
		});
	});

	test("the dock is at least 120 and at most 60 % of the column", () => {
		expect(at(1360, 860, { dockOpen: true, dockHeight: 10 }).dock.height).toBe(
			120,
		);
		expect(
			at(1360, 860, { dockOpen: true, dockHeight: 9000 }).dock.height,
		).toBe(Math.floor(860 * 0.6));
		expect(at(1360, 860, { dockOpen: true }).dock.limits).toEqual({
			min: 120,
			max: Math.floor(860 * 0.6),
		});
	});

	test("the inspector keeps its width while the viewer has 280 px beside it, then narrows to 260, and then the viewer gives", () => {
		const wide = (group: number, stored = 300) =>
			inspectorIn(group, stored).width;
		expect(wide(580)).toBe(300);
		expect(wide(579)).toBe(299);
		expect(wide(540)).toBe(260);
		expect(wide(480)).toBe(260);
		expect(wide(700, 420)).toBe(420);
		expect(wide(699, 420)).toBe(419);
		// What its divider can reach is what this window has room for.
		expect(inspectorIn(584, 300).limits).toEqual({ min: 260, max: 304 });
		expect(inspectorIn(480, 300).limits).toEqual({ min: 260, max: 260 });
		expect(inspectorIn(2000, 300).limits).toEqual({ min: 260, max: 420 });
	});

	test("at every window side by side the inspector is beside the viewer: at least 260 px of it and 220 of the viewer", () => {
		for (let width = 868; width <= 2000; width += 7)
			for (const inspectorWidth of [260, 300, 420]) {
				const shown = at(width, 860, { inspectorOpen: true, inspectorWidth });
				expect(shown.inspector.placement, `${width}`).toBe("docked");
				expect(shown.inspector.width, `${width}`).toBeGreaterThanOrEqual(260);
				expect(shown.viewerWidth, `${width}`).toBeGreaterThanOrEqual(220);
				expect(shown.viewerWidth + shown.inspector.width, `${width}`).toBe(
					shown.canvas.width,
				);
				// It narrows before the viewer has less than 280.
				if (shown.viewerWidth < 280)
					expect(shown.inspector.width, `${width}`).toBe(260);
			}
	});

	test("a split is offered at 641 px of canvas and not at 640: each group keeps 320 and the seam is one", () => {
		expect(at(1360, 860).splitOffered).toBe(true);
		expect(at(1280, 800).splitOffered).toBe(false);
		expect(at(720, 900).splitOffered).toBe(true);
		const first = (stored: Partial<StoredLayout>) => {
			let width = 1000;
			while (!at(width, 860, stored).splitOffered) width++;
			return at(width, 860, stored).canvas.width;
		};
		expect(first({})).toBe(641);
		// The group that has the inspector in it keeps 480: the inspector's 260 and 220 of the viewer.
		expect(first({ inspectorOpen: true })).toBe(320 + 1 + 480);
	});

	test("the title row is a row of its own with the switch below 868 px, and keeps its words down to 560", () => {
		expect(at(1360, 860).titleRow).toEqual({
			own: false,
			switch: false,
			words: true,
			controls: true,
			overTabs: false,
		});
		expect(at(867, 800).titleRow).toEqual({
			own: true,
			switch: true,
			words: true,
			controls: true,
			overTabs: false,
		});
		expect(at(560, 800).titleRow.words).toBe(true);
		expect(at(559, 800).titleRow.words).toBe(false);
		// Below 420 px the row has room for the sidebar's toggle, the switch and "No limits" alone.
		expect(at(420, 800).titleRow.controls).toBe(true);
		expect(at(419, 800).titleRow.controls).toBe(false);
		// The tabs start after the sidebar's toggle wherever the sidebar is not beside them.
		expect(at(1360, 860, { sidebarOpen: false }).titleRow.overTabs).toBe(true);
		expect(at(960, 860).titleRow.overTabs).toBe(true);
	});

	test("a notice takes its height from the canvas and from the agent panel, and nothing from any width", () => {
		const size = { width: 1360, height: 860 };
		const stored = { ...DEFAULT_LAYOUT, dockOpen: true };
		const without = shownLayout(size, stored, everything);
		const told = shownLayout({ ...size, notice: 42 }, stored, everything);
		expect(told.agent.height).toBe(without.agent.height - 42);
		expect(told.canvas.height).toBe(without.canvas.height - 42);
		expect(told.dock.height).toBe(without.dock.height);
		expect([told.sidebar.width, told.canvas.width, told.agent.width]).toEqual([
			without.sidebar.width,
			without.canvas.width,
			without.agent.width,
		]);
	});
});

test.describe("a region with no view", () => {
	test("takes no room and has no toggle: with nothing hosted the canvas has the whole window", () => {
		for (const size of [
			[1360, 860],
			[960, 1080],
			[720, 900],
			[640, 512],
		]) {
			const shown = at(
				size[0],
				size[1],
				{ inspectorOpen: true, dockOpen: true },
				NOTHING_HOSTED,
			);
			expect(shown.canvas.width).toBe(size[0]);
			expect(shown.canvas.height).toBe(size[1] - (size[0] < 868 ? 44 : 0));
			for (const region of ["sidebar", "agent", "inspector", "dock"] as const)
				expect(shown[region].placement).toBe("none");
			expect(shown.titleRow.switch).toBe(false);
		}
	});

	test("each region that is not hosted is the only one that is missing, and the sums still hold", () => {
		const without = (region: keyof Hosted) => ({
			...everything,
			[region]: false,
		});
		const noSidebar = at(1360, 860, {}, without("sidebar"));
		expect(noSidebar.canvas.width).toBe(1360 - 400);
		expect(noSidebar.sidebar.placement).toBe("none");
		const noAgent = at(1360, 860, {}, without("agent"));
		expect(noAgent.canvas.width).toBe(1360 - 264);
		expect(noAgent.agent.placement).toBe("none");
		const noDock = at(1360, 860, { dockOpen: true }, without("dock"));
		expect(noDock.canvas.height).toBe(860);
		const noInspector = at(
			1360,
			860,
			{ inspectorOpen: true },
			without("inspector"),
		);
		expect(noInspector.inspector.placement).toBe("none");
		expect(noInspector.viewerWidth).toBe(696);
		// Narrow, with no agent panel: there is only the canvas, and no switch.
		const narrow = at(700, 800, { main: "agent" }, without("agent"));
		expect(narrow.main).toBe("canvas");
		expect(narrow.titleRow.switch).toBe(false);
		expect(narrow.canvas.hidden).toBe(false);
	});

	test("a region that is closed takes no room, and toggles come back with the same sizes", () => {
		const closed = at(1360, 860, { sidebarOpen: false, agentOpen: false });
		expect(closed.sidebar.placement).toBe("closed");
		expect(closed.agent.placement).toBe("closed");
		expect(closed.canvas.width).toBe(1360);
		const open = at(1360, 860, { sidebarOpen: true, agentOpen: true });
		expect(open.canvas.width).toBe(696);
	});
});

test.describe("below 868: one main region at a time", () => {
	test("the region that is not shown is kept, and the switch says which shows", () => {
		const canvas = at(760, 800, { main: "canvas" });
		expect(canvas.main).toBe("canvas");
		expect(canvas.canvas.hidden).toBe(false);
		expect(canvas.agent).toMatchObject({ placement: "closed", takes: 0 });
		const agent = at(760, 800, { main: "agent" });
		expect(agent.main).toBe("agent");
		expect(agent.canvas.hidden).toBe(true);
		expect(agent.agent).toMatchObject({ placement: "docked", width: 760 });
		// A window that grows past 868 shows both.
		expect(at(900, 800, { main: "agent" }).canvas.hidden).toBe(false);
		expect(at(900, 800, { main: "agent" }).main).toBe("canvas");
	});

	test("the slide-over is 288 px wide and never wider than the window", () => {
		expect(at(960, 600).sidebar).toMatchObject({
			placement: "sheet",
			width: 288,
		});
		// It has one width, whatever the docked sidebar was dragged to.
		expect(at(700, 800, { sidebarWidth: 400 }).sidebar.width).toBe(288);
		expect(at(240, 600).sidebar.width).toBe(240);
	});
});

test.describe("F6", () => {
	test("visits the visible regions in reading order: title row, sidebar, canvas, inspector, lower panel, agent panel", () => {
		const all = at(1360, 860, { inspectorOpen: true, dockOpen: true });
		expect(f6Order(all)).toEqual([
			"titlerow",
			"sidebar",
			"canvas",
			"inspector",
			"dock",
			"agent",
		]);
		// A region that is closed, a sheet that is shut, or one that nothing is hosted in is no stop.
		expect(f6Order(at(1360, 860))).toEqual([
			"titlerow",
			"sidebar",
			"canvas",
			"agent",
		]);
		expect(f6Order(at(1360, 860, { sidebarOpen: false }))).toEqual([
			"titlerow",
			"canvas",
			"agent",
		]);
		expect(f6Order(at(960, 860))).toEqual(["titlerow", "canvas", "agent"]);
		expect(f6Order(at(1360, 860, {}, NOTHING_HOSTED))).toEqual([
			"titlerow",
			"canvas",
		]);
		// Below 868 the one main region that shows.
		// There the agent's strip at the canvas's foot is a stop of its own.
		expect(f6Order(at(720, 800))).toEqual(["titlerow", "canvas", "strip"]);
		expect(f6Order(at(700, 800, { main: "agent" }))).toEqual([
			"titlerow",
			"agent",
		]);
	});

	test("goes on and back, and wraps at the ends", () => {
		const order = f6Order(at(1360, 860));
		expect(nextRegion(order, "titlerow", false)).toBe("sidebar");
		expect(nextRegion(order, "agent", false)).toBe("titlerow");
		expect(nextRegion(order, "titlerow", true)).toBe("agent");
		expect(nextRegion(order, "canvas", true)).toBe("sidebar");
		// From outside every region: the first, or the last.
		expect(nextRegion(order, null, false)).toBe("titlerow");
		expect(nextRegion(order, null, true)).toBe("agent");
		expect(nextRegion(order, "inspector", false)).toBe("titlerow");
	});
});

test.describe("sizes the person sets", () => {
	test("a divider moved in a squeezed window starts from the size shown and moves the line by what the person moved", () => {
		// At 1200 the sidebar is stored at 400 and the window shows 320 of it; the canvas has nothing to spare.
		const squeezed = at(1200, 860, { sidebarWidth: 400 });
		expect(squeezed.sidebar.width).toBe(320);
		expect(squeezed.sidebar.limits.max).toBe(320);
		// 10 px smaller is 310, as the person sees it: the line goes where the pointer goes, and 310 is what is stored.
		const smaller = resized(
			squeezed.sidebar.width,
			-10,
			squeezed.sidebar.limits,
		);
		expect(smaller).toBe(310);
		const after = at(1200, 860, { sidebarWidth: smaller });
		expect(after.sidebar.width).toBe(310);
		// The 10 px the window had taken are now the canvas's to give: 10 px bigger again is 320, and so on both ways.
		expect(after.sidebar.limits.max).toBe(320);
		expect(resized(after.sidebar.width, 10, after.sidebar.limits)).toBe(320);
		expect(resized(after.sidebar.width, -10, after.sidebar.limits)).toBe(300);
		// Bigger than the window shows is not possible, and the move stops there instead of storing what is not shown.
		expect(resized(squeezed.sidebar.width, 10, squeezed.sidebar.limits)).toBe(
			320,
		);
		// The window grows afterwards: what the person left is shown, and the old 400 does not come back.
		expect(at(1500, 860, { sidebarWidth: smaller }).sidebar.width).toBe(310);
	});

	test("another region's divider moved beside a squeezed one leaves what is stored of the squeezed one", () => {
		// The agent panel takes 10 px more at 1200: the sidebar, which is the first to give way, shows 10 px less, and is
		// still stored at 400.
		const squeezed = at(1200, 860, { sidebarWidth: 400 });
		expect(squeezed.agent.limits.max).toBe(400 + (320 - 200));
		const agentWidth = resized(squeezed.agent.width, 10, squeezed.agent.limits);
		const shown = at(1200, 860, { sidebarWidth: 400, agentWidth });
		expect(shown.agent.width).toBe(410);
		expect(shown.sidebar.width).toBe(310);
	});

	test("every size stays in its range", () => {
		expect(resized(248, -1000, { min: 200, max: 400 })).toBe(200);
		expect(resized(248, 1000, { min: 200, max: 400 })).toBe(400);
		expect(resized(400, -1000, { min: 340, max: 640 })).toBe(340);
		expect(resized(400, 1000, { min: 340, max: 640 })).toBe(640);
		// And not past what the window lets it reach.
		expect(resized(388, 20, at(868, 640).agent.limits)).toBe(388);
		expect(resized(388, -50, at(868, 640).agent.limits)).toBe(340);
		expect(sizeOf("agent", "min")).toBe(340);
		expect(sizeOf("agent", "default")).toBe(400);
		expect(sizeOf("agent", "max")).toBe(640);
		expect(sizeOf("dock", "max", 796)).toBe(477);
	});

	test("the divider's limits are what the window lets it reach", () => {
		// At 868 the canvas has nothing to spare and the sidebar is a sheet: the agent panel cannot grow.
		expect(at(868, 640).agent.limits).toEqual({ min: 340, max: 388 });
		// Wide: the agent panel can grow into the canvas's slack and what the sidebar can give.
		const wide = at(1360, 860);
		expect(wide.agent.limits.max).toBe(
			Math.min(640, 400 + (696 - 480) + (264 - 200)),
		);
		expect(wide.sidebar.limits.max).toBe(Math.min(400, 264 + (696 - 480)));
		expect(wide.sidebar.limits.min).toBe(200);
	});
});

test.describe("the stored layout", () => {
	const custom: StoredLayout = {
		...DEFAULT_LAYOUT,
		sidebarWidth: 300,
		agentWidth: 500,
		inspectorWidth: 360,
		dockHeight: 200,
		sidebarOpen: false,
		agentOpen: true,
		inspectorOpen: true,
		dockOpen: true,
		main: "agent",
		folded: { tools: false, data: true },
		dockView: "jobs",
	};

	test("round trip: what is written is what is read, under the key of the project", () => {
		const storage = memory();
		writeLayout("p1", custom, storage);
		expect([...storage.map.keys()]).toEqual(["isd.layout.v2:p1"]);
		expect(layoutKey("p1")).toBe("isd.layout.v2:p1");
		expect(readLayout("p1", storage)).toEqual(custom);
		expect(
			JSON.parse(storage.map.get("isd.layout.v2:p1") as string).version,
		).toBe(1);
	});

	test("one project's layout never shows in another", () => {
		const storage = memory();
		writeLayout("p1", custom, storage);
		expect(readLayout("p2", storage)).toEqual(DEFAULT_LAYOUT);
		writeLayout("p2", { ...custom, folded: {}, sidebarWidth: 210 }, storage);
		expect(readLayout("p1", storage)).toEqual(custom);
		expect(readLayout("p2", storage).sidebarWidth).toBe(210);
		// A key that is a prefix of another is another project.
		expect(readLayout("p", storage)).toEqual(DEFAULT_LAYOUT);
	});

	test("a damaged value gives the defaults", () => {
		for (const raw of [
			"",
			"{",
			"not json",
			"null",
			"[]",
			"42",
			'"text"',
			"true",
		]) {
			const storage = memory();
			storage.setItem(layoutKey("p"), raw);
			expect(readLayout("p", storage), raw).toEqual(DEFAULT_LAYOUT);
		}
	});

	test("an older or newer version is ignored and the defaults are used", () => {
		for (const version of [0, 2, 99, "1", null, undefined]) {
			const storage = memory();
			storage.setItem(layoutKey("p"), JSON.stringify({ ...custom, version }));
			expect(readLayout("p", storage), String(version)).toEqual(DEFAULT_LAYOUT);
		}
		const storage = memory();
		const { version: _gone, ...without } = custom;
		storage.setItem(layoutKey("p"), JSON.stringify(without));
		expect(readLayout("p", storage)).toEqual(DEFAULT_LAYOUT);
	});

	test("sizes out of their ranges are clamped when read, and other fields that are wrong take their default", () => {
		const storage = memory();
		storage.setItem(
			layoutKey("p"),
			JSON.stringify({
				version: 1,
				sidebarWidth: 5000,
				agentWidth: -4,
				inspectorWidth: "wide",
				dockHeight: 3,
				sidebarOpen: "yes",
				agentOpen: false,
				main: 7,
				folded: { data: "yes", tools: true },
				dockView: 12,
			}),
		);
		expect(readLayout("p", storage)).toEqual({
			...DEFAULT_LAYOUT,
			sidebarWidth: 400,
			agentWidth: 340,
			inspectorWidth: 300,
			dockHeight: 120,
			agentOpen: false,
			folded: { tools: true },
		});
		// A layout that the frame before this one wrote: what is gone from it is left out, and the rest is kept.
		expect(
			normalized({ agentSide: "left", sidebarView: "files", agentWidth: 500 }),
		).toEqual({ ...DEFAULT_LAYOUT, agentWidth: 500 });
		expect(normalized({ folded: ["data"] }).folded).toEqual({});
		expect(normalized({ agentWidth: Number.NaN }).agentWidth).toBe(400);
		expect(
			normalized({ agentWidth: Number.POSITIVE_INFINITY }).agentWidth,
		).toBe(400);
	});

	test("what is read can always be drawn: every value gives a layout inside the ranges", () => {
		for (const sidebarWidth of [-1e9, 0, 199, 200, 248, 400, 401, 1e9])
			for (const agentWidth of [-1e9, 339, 340, 640, 641, 1e9]) {
				const storage = memory();
				storage.setItem(
					layoutKey("p"),
					JSON.stringify({ version: 1, sidebarWidth, agentWidth }),
				);
				const read = readLayout("p", storage);
				expect(read.sidebarWidth).toBeGreaterThanOrEqual(200);
				expect(read.sidebarWidth).toBeLessThanOrEqual(400);
				expect(read.agentWidth).toBeGreaterThanOrEqual(340);
				expect(read.agentWidth).toBeLessThanOrEqual(640);
			}
	});

	test("Reset layout forgets one project's layout and no other", () => {
		const storage = memory();
		writeLayout("p1", custom, storage);
		writeLayout("p2", custom, storage);
		expect(resetLayout("p1", storage)).toEqual(DEFAULT_LAYOUT);
		expect(readLayout("p1", storage)).toEqual(DEFAULT_LAYOUT);
		expect(readLayout("p2", storage)).toEqual(custom);
	});

	test("storage that is missing or fails does not break the window", () => {
		expect(readLayout("p", null)).toEqual(DEFAULT_LAYOUT);
		expect(() => writeLayout("p", custom, null)).not.toThrow();
		const failing: StorageLike = {
			getItem: () => {
				throw new Error("blocked");
			},
			setItem: () => {
				throw new Error("full");
			},
			removeItem: () => {
				throw new Error("blocked");
			},
		};
		expect(readLayout("p", failing)).toEqual(DEFAULT_LAYOUT);
		expect(() => writeLayout("p", custom, failing)).not.toThrow();
		expect(() => resetLayout("p", failing)).not.toThrow();
	});
});

test.describe("what the palette finds", () => {
	const all = [
		"Why did job 14 fail? Agent 3",
		"Fold rna-7 at 25 °C and compare the two structures with the one in the paper Agent 2",
		"New session new-session",
		"RNA-001 rna-001",
		"Show Inspector toggle-inspector",
	];
	const found = (typed: string) =>
		all
			.map((text) => [matchOf(text, typed), text.split(" ")[0]] as const)
			.filter(([score]) => score > 0)
			.sort(([a], [b]) => b - a)
			.map(([, name]) => name);

	test("begins with it, or has words that do, in any order", () => {
		expect(found("new ses")).toEqual(["New"]);
		expect(found("fail job")).toEqual(["Why"]);
		expect(found("job 14")).toEqual(["Why"]);
		expect(found("agent 2")).toEqual(["Fold"]);
		expect(found("inspector")).toEqual(["Show"]);
		// What begins with it comes first.
		expect(found("rna")).toEqual(["RNA-001", "Fold"]);
	});

	test("with or without the signs in a name, and in the middle of a word last", () => {
		expect(found("rna-7")).toEqual(["Fold"]);
		expect(found("rna7")).toEqual(["Fold"]);
		expect(found("001")).toEqual(["RNA-001"]);
		expect(found("spect")).toEqual(["Show"]);
	});

	test("however large its letters are, and however they are put together", () => {
		const path = "data/Größe Ångström.csv";
		for (const typed of ["größe", "GRÖSSE", "grösse", "ÅNGSTRÖM data"]) {
			expect(hasWords(path, typed)).toBe(true);
			expect(hasWords(path.normalize("NFD"), typed)).toBe(true);
			expect(hasWords(path, typed.normalize("NFD"))).toBe(true);
			expect(matchOf(path.normalize("NFD"), typed)).toBeGreaterThan(0);
		}
		expect(hasWords(path, "grosse")).toBe(false);
	});

	test("never by letters that only stand in a row somewhere", () => {
		expect(found("ftp")).toEqual([]);
		expect(found("?")).toEqual([]);
		expect(found("  ")).toHaveLength(all.length);
	});
});

test.describe("the keys of the shell, registered once with their scope", () => {
	test("are exactly the keys of section 11 that the shell owns", () => {
		expect(SHELL_KEYS.map((k) => [k.id, k.keys])).toEqual([
			["region.next", "F6"],
			["region.previous", "Shift+F6"],
			["sidebar", "Mod+B"],
			["dock", "Mod+J"],
			["inspector", "Mod+I"],
			["agent", "Mod+Shift+A"],
			["composer", "Mod+L"],
			["request", "Mod+Shift+R"],
			["list", "Mod+Shift+E"],
			["palette", "Mod+K"],
			["palette", "Mod+Shift+P"],
			["palette", "Mod+Shift+F"],
			["new", "Mod+N"],
			["settings", "Mod+,"],
		]);
		expect(TOGGLE_KEYS).toEqual({
			sidebar: "Mod+B",
			dock: "Mod+J",
			inspector: "Mod+I",
			agent: "Mod+Shift+A",
		});
		// No key is registered twice.
		expect(new Set(SHELL_KEYS.map((k) => k.keys)).size).toBe(SHELL_KEYS.length);
	});

	test("F6 and every combination of Mod with Shift always reach Studio; Mod+L does but for a terminal; the other keys have the studio scope", () => {
		for (const key of SHELL_KEYS) {
			const always =
				key.keys.endsWith("F6") ||
				(key.keys.split("+").includes("Shift") && key.keys.includes("Mod"));
			expect(key.scope, key.keys).toBe(
				always ? "always" : key.id === "composer" ? "not-terminal" : "studio",
			);
		}
	});

	test("an editor keeps the keys it binds, a terminal keeps all but the Command keys on macOS", () => {
		for (const platform of ["mac", "other"] as const) {
			for (const focus of ["editor", "terminal", "other"] as const)
				expect(
					reachesStudio("always", focus, platform),
					`always ${focus} ${platform}`,
				).toBe(true);
			expect(reachesStudio("studio", "other", platform)).toBe(true);
			// Section 11: an editor keeps the keys it binds and no others.
			expect(reachesStudio("studio", "editor", platform, true)).toBe(false);
			expect(reachesStudio("studio", "editor", platform, false)).toBe(true);
			expect(reachesStudio("studio", "editor", platform)).toBe(true);
			expect(reachesStudio("always", "editor", platform, true)).toBe(true);
		}
		expect(reachesStudio("not-terminal", "editor", "other", true)).toBe(true);
		expect(reachesStudio("not-terminal", "terminal", "mac")).toBe(true);
		expect(reachesStudio("not-terminal", "terminal", "other")).toBe(false);
		expect(reachesStudio("studio", "terminal", "mac")).toBe(true);
		expect(reachesStudio("studio", "terminal", "other")).toBe(false);
	});
});
