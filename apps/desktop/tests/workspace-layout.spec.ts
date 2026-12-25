import { expect, test } from "@playwright/test";
import {
	reachesStudio,
	SHELL_KEYS,
	TOGGLE_KEYS,
	VIEW_KEYS,
} from "../src/workspace/keys";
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
import { fitStatusItems, type StatusMeasure } from "../src/workspace/status";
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
	test("1360 × 860, the new default: wide, canvas 664, and the inspector stands beside 364 px of the viewer", () => {
		const shown = at(1360, 860, { inspectorOpen: true });
		expect(shown.band).toBe("wide");
		expect(shown.rail.width).toBe(48);
		expect(shown.sidebar).toMatchObject({ placement: "docked", width: 248 });
		expect(shown.agent).toMatchObject({ placement: "docked", width: 400 });
		expect(shown.canvas.width).toBe(664);
		expect(shown.inspector).toMatchObject({
			placement: "docked",
			width: 300,
		});
		expect(shown.viewerWidth).toBe(364);
	});

	test("1280 × 800: wide, canvas 584, and the inspector stands beside 284 px of the viewer", () => {
		const shown = at(1280, 800, { inspectorOpen: true });
		expect(shown.band).toBe("wide");
		expect(shown.canvas.width).toBe(584);
		expect(shown.inspector).toMatchObject({ placement: "docked", width: 300 });
		expect(shown.viewerWidth).toBe(284);
	});

	test("960 × 1080, half of a 1920 screen: medium, the sidebar a sheet, canvas 512, agent panel 400", () => {
		const shown = at(960, 1080);
		expect(shown.band).toBe("medium");
		expect(shown.sidebar.placement).toBe("sheet");
		expect(shown.sidebar.takes).toBe(0);
		expect(shown.canvas.width).toBe(512);
		expect(shown.agent).toMatchObject({ placement: "docked", width: 400 });
	});

	test("900 × 640, the version 1 default: medium, canvas 480, the agent panel gives way to 372 and is 576 high", () => {
		const shown = at(900, 640);
		expect(shown.band).toBe("medium");
		expect(shown.canvas.width).toBe(480);
		expect(shown.agent).toMatchObject({ width: 372, height: 576 });
		expect(shown.agent.short).toBe(false);
	});

	test("720 × 900, half of a 1440 screen: narrow, one main region at a time, canvas 672", () => {
		const shown = at(720, 900);
		expect(shown.band).toBe("narrow");
		expect(shown.rail).toMatchObject({ shown: true, folded: false, width: 48 });
		expect(shown.canvas.width).toBe(672);
		expect(shown.main).toBe("canvas");
		expect(shown.agent.placement).toBe("closed");
		// The sidebar, the inspector and the dock open as sheets.
		expect(shown.sidebar.placement).toBe("sheet");
		expect(shown.inspector.placement).toBe("sheet");
		expect(shown.dock.placement).toBe("sheet");
	});
});

test.describe("the give-way order", () => {
	test("the sidebar gives way first, the agent panel second, each down to its minimum, and the canvas keeps 480", () => {
		const stored = { sidebarWidth: 400, agentWidth: 640 };
		// Room for everything: 1360 − 48 − 400 − 640 = 272 is too little for the canvas, so something must give. The sidebar
		// goes first, all the way to 200, and the agent panel then gives what is still missing.
		const tight = at(1180, 800, stored);
		expect(tight.canvas.width).toBe(SIZES.canvasMin);
		expect(tight.sidebar.takes).toBe(SIZES.sidebar.min);
		expect(tight.agent.takes).toBe(1180 - 48 - 200 - 480);
		// A window that needs less: the sidebar alone gives, and the agent panel keeps what it was given.
		const some = at(1200, 800, { sidebarWidth: 400, agentWidth: 400 });
		expect(some.canvas.width).toBe(SIZES.canvasMin);
		expect(some.agent.takes).toBe(400);
		expect(some.sidebar.takes).toBe(1200 - 48 - 400 - 480);
		expect(some.sidebar.takes).toBeGreaterThan(SIZES.sidebar.min);
	});

	test("what is stored is not changed, and comes back when the window grows", () => {
		const stored: StoredLayout = {
			...DEFAULT_LAYOUT,
			sidebarWidth: 320,
			agentWidth: 520,
		};
		const before = JSON.stringify(stored);
		const small = shownLayout({ width: 1200, height: 800 }, stored, everything);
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

	test("the agent panel gives way in the medium layout alone, down to 340 at 868", () => {
		expect(at(868, 700).agent.width).toBe(340);
		expect(at(868, 700).canvas.width).toBe(480);
		expect(at(868, 700, { agentWidth: 640 }).agent.width).toBe(340);
		expect(at(1100, 700, { agentWidth: 640 }).agent.width).toBe(
			1100 - 48 - 480,
		);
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
				agentSide: "left",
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
								shown.rail.width +
									shown.sidebar.takes +
									shown.canvas.width +
									shown.agent.takes ===
									width,
								"widths add up",
								label,
							);
						} else
							check(
								shown.canvas.width === width - shown.rail.width,
								"main region",
								label,
							);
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
		// At 1180 the canvas has 484 with the defaults: 48 + 248 + 400 + 484.
		expect(at(1180, 800).canvas.width).toBe(484);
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

	test("720 keeps the rail and 719 folds it into a menu button", () => {
		expect(BREAKPOINTS.railFolds).toBe(720);
		expect(at(720, 800).rail).toMatchObject({ shown: true, folded: false });
		expect(at(719, 800).rail).toMatchObject({
			shown: false,
			folded: true,
			width: 0,
		});
		// Folded, the main region has the whole window.
		expect(at(719, 800).canvas.width).toBe(719);
		// Wide and medium windows are never folded.
		expect(at(868, 800).rail.folded).toBe(false);
	});

	test("the agent panel is short below 480 px of height and the canvas below 360, values the frame exposes to what it hosts", () => {
		expect(HEIGHTS).toEqual({ agentShort: 480, canvasShort: 360 });
		const chrome = SIZES.topbarHeight + SIZES.statusHeight;
		expect(at(1360, chrome + 479).agent).toMatchObject({
			height: 479,
			short: true,
		});
		expect(at(1360, chrome + 480).agent).toMatchObject({
			height: 480,
			short: false,
		});
		expect(at(1360, chrome + 359).canvas).toMatchObject({
			height: 359,
			short: true,
		});
		expect(at(1360, chrome + 360).canvas).toMatchObject({
			height: 360,
			short: false,
		});
		// An open dock takes from the canvas and nothing else: the agent panel keeps the column's whole height.
		const docked = at(1360, 860, { dockOpen: true });
		expect(docked.canvas.height).toBe(860 - chrome - 240);
		expect(docked.agent.height).toBe(860 - chrome);
		// At 900 × 640 the panel is 576 high and not short; with the dock open the canvas is 336 and is.
		expect(at(900, 640, { dockOpen: true }).canvas).toMatchObject({
			height: 336,
			short: true,
		});
	});

	test("the dock is at least 120 and at most 60 % of the column", () => {
		expect(at(1360, 860, { dockOpen: true, dockHeight: 10 }).dock.height).toBe(
			120,
		);
		expect(
			at(1360, 860, { dockOpen: true, dockHeight: 9000 }).dock.height,
		).toBe(Math.floor((860 - 64) * 0.6));
		expect(at(1360, 860, { dockOpen: true }).dock.limits).toEqual({
			min: 120,
			max: Math.floor((860 - 64) * 0.6),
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

	test("the top bar and the status bar change at their widths", () => {
		expect(at(1360, 860).topbar).toMatchObject({
			tier: "full",
			switch: false,
		});
		expect(at(867, 800).topbar).toMatchObject({
			tier: "switch",
			switch: true,
		});
		expect(at(559, 800).topbar.tier).toBe("compact");
		expect(at(560, 800).topbar.tier).toBe("switch");
		expect(at(399, 800).topbar.projectAsIcon).toBe(true);
		expect(at(400, 800).topbar.projectAsIcon).toBe(false);
		expect(at(479, 800).status.iconsOnly).toBe(true);
		expect(at(480, 800).status.iconsOnly).toBe(false);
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
			expect(shown.canvas.height).toBe(size[1] - 64);
			for (const region of ["sidebar", "agent", "inspector", "dock"] as const)
				expect(shown[region].placement).toBe("none");
			expect(shown.rail).toMatchObject({
				offered: false,
				shown: false,
				folded: false,
				width: 0,
			});
			expect(shown.topbar.switch).toBe(false);
		}
	});

	test("each region that is not hosted is the only one that is missing, and the sums still hold", () => {
		const without = (region: keyof Hosted) => ({
			...everything,
			[region]: false,
		});
		const noSidebar = at(1360, 860, {}, without("sidebar"));
		expect(noSidebar.rail.width).toBe(0);
		expect(noSidebar.canvas.width).toBe(1360 - 400);
		expect(noSidebar.sidebar.placement).toBe("none");
		const noAgent = at(1360, 860, {}, without("agent"));
		expect(noAgent.canvas.width).toBe(1360 - 48 - 248);
		expect(noAgent.agent.placement).toBe("none");
		const noDock = at(1360, 860, { dockOpen: true }, without("dock"));
		expect(noDock.canvas.height).toBe(860 - 64);
		const noInspector = at(
			1360,
			860,
			{ inspectorOpen: true },
			without("inspector"),
		);
		expect(noInspector.inspector.placement).toBe("none");
		expect(noInspector.viewerWidth).toBe(664);
		// Narrow, with no agent panel: there is only the canvas, and no switch.
		const narrow = at(700, 800, { main: "agent" }, without("agent"));
		expect(narrow.main).toBe("canvas");
		expect(narrow.topbar.switch).toBe(false);
		expect(narrow.canvas.hidden).toBe(false);
	});

	test("a region that is closed takes no room, and toggles come back with the same sizes", () => {
		const closed = at(1360, 860, { sidebarOpen: false, agentOpen: false });
		expect(closed.sidebar.placement).toBe("closed");
		expect(closed.agent.placement).toBe("closed");
		expect(closed.canvas.width).toBe(1360 - 48);
		const open = at(1360, 860, { sidebarOpen: true, agentOpen: true });
		expect(open.canvas.width).toBe(664);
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
		expect(agent.agent).toMatchObject({ placement: "docked", width: 760 - 48 });
		// A window that grows past 868 shows both.
		expect(at(900, 800, { main: "agent" }).canvas.hidden).toBe(false);
		expect(at(900, 800, { main: "agent" }).main).toBe("canvas");
	});

	test("a sheet is never wider than the main region", () => {
		expect(at(320, 600).sidebar).toMatchObject({
			placement: "sheet",
			width: 248,
		});
		expect(at(240, 600).sidebar.width).toBe(240);
		expect(at(700, 800).sidebar.width).toBe(248);
	});
});

test.describe("the agent panel on the left", () => {
	test("has the same widths and comes before the sidebar in the order of F6", () => {
		const right = at(1360, 860);
		const left = at(1360, 860, { agentSide: "left" });
		expect(left.canvas.width).toBe(right.canvas.width);
		expect(left.agent).toMatchObject({ side: "left", width: 400 });
		expect(f6Order(right)).toEqual([
			"topbar",
			"sidebar",
			"canvas",
			"agent",
			"status",
		]);
		expect(f6Order(left)).toEqual([
			"topbar",
			"agent",
			"sidebar",
			"canvas",
			"status",
		]);
		// Below 868 the agent panel is a main region and is visited in its turn.
		expect(f6Order(at(700, 800, { agentSide: "left", main: "agent" }))).toEqual(
			["topbar", "agent", "status"],
		);
	});
});

test.describe("F6", () => {
	test("visits the visible regions in reading order: top bar, sidebar, canvas, inspector, dock, agent panel, status bar", () => {
		const all = at(1360, 860, { inspectorOpen: true, dockOpen: true });
		expect(f6Order(all)).toEqual([
			"topbar",
			"sidebar",
			"canvas",
			"inspector",
			"dock",
			"agent",
			"status",
		]);
		// A region that is closed or not hosted is not visited.
		expect(f6Order(at(1360, 860))).toEqual([
			"topbar",
			"sidebar",
			"canvas",
			"agent",
			"status",
		]);
		expect(f6Order(at(1360, 860, {}, NOTHING_HOSTED))).toEqual([
			"topbar",
			"canvas",
			"status",
		]);
	});

	test("the rail belongs to the sidebar's stop: with the sidebar closed, or a sheet that is shut, the stop is still there", () => {
		// The sidebar closed: the stop lands on the rail, in the same place of the order.
		expect(f6Order(at(1360, 860, { sidebarOpen: false }))).toEqual([
			"topbar",
			"sidebar",
			"canvas",
			"agent",
			"status",
		]);
		// A sheet that is shut, in the medium and in the narrow layout, while the rail is there.
		expect(f6Order(at(960, 860))).toEqual([
			"topbar",
			"sidebar",
			"canvas",
			"agent",
			"status",
		]);
		expect(f6Order(at(720, 800))).toEqual([
			"topbar",
			"sidebar",
			"canvas",
			"status",
		]);
		// The rail folds into the top bar's menu below 720: there is no rail to land on.
		expect(f6Order(at(719, 800))).toEqual(["topbar", "canvas", "status"]);
		// A sidebar with no view has no rail and no stop.
		expect(
			f6Order(at(1360, 860, {}, { ...everything, sidebar: false })),
		).toEqual(["topbar", "canvas", "agent", "status"]);
		// With the agent panel on the left it still comes before the sidebar's stop.
		expect(
			f6Order(at(1360, 860, { agentSide: "left", sidebarOpen: false })),
		).toEqual(["topbar", "agent", "sidebar", "canvas", "status"]);
	});

	test("goes on and back, and wraps at the ends", () => {
		const order = f6Order(at(1360, 860));
		expect(nextRegion(order, "topbar", false)).toBe("sidebar");
		expect(nextRegion(order, "status", false)).toBe("topbar");
		expect(nextRegion(order, "topbar", true)).toBe("status");
		expect(nextRegion(order, "canvas", true)).toBe("sidebar");
		// From outside every region: the first, or the last.
		expect(nextRegion(order, null, false)).toBe("topbar");
		expect(nextRegion(order, null, true)).toBe("status");
		expect(nextRegion(order, "inspector", false)).toBe("topbar");
	});
});

test.describe("sizes the person sets", () => {
	test("a divider moved in a squeezed window starts from the size shown and moves the line by what the person moved", () => {
		// At 1250 the sidebar is stored at 400 and the window shows 322 of it; the canvas has nothing to spare.
		const squeezed = at(1250, 860, { sidebarWidth: 400 });
		expect(squeezed.sidebar.width).toBe(322);
		expect(squeezed.sidebar.limits.max).toBe(322);
		// 10 px smaller is 312, as the person sees it: the line goes where the pointer goes, and 312 is what is stored.
		const smaller = resized(
			squeezed.sidebar.width,
			-10,
			squeezed.sidebar.limits,
		);
		expect(smaller).toBe(312);
		const after = at(1250, 860, { sidebarWidth: smaller });
		expect(after.sidebar.width).toBe(312);
		// The 10 px the window had taken are now the canvas's to give: 10 px bigger again is 322, and so on both ways.
		expect(after.sidebar.limits.max).toBe(322);
		expect(resized(after.sidebar.width, 10, after.sidebar.limits)).toBe(322);
		expect(resized(after.sidebar.width, -10, after.sidebar.limits)).toBe(302);
		// Bigger than the window shows is not possible, and the move stops there instead of storing what is not shown.
		expect(resized(squeezed.sidebar.width, 10, squeezed.sidebar.limits)).toBe(
			322,
		);
		// The window grows afterwards: what the person left is shown, and the old 400 does not come back.
		expect(at(1500, 860, { sidebarWidth: smaller }).sidebar.width).toBe(312);
	});

	test("another region's divider moved beside a squeezed one leaves what is stored of the squeezed one", () => {
		// The agent panel takes 10 px more at 1250: the sidebar, which is the first to give way, shows 10 px less, and is
		// still stored at 400.
		const squeezed = at(1250, 860, { sidebarWidth: 400 });
		expect(squeezed.agent.limits.max).toBe(400 + (322 - 200));
		const agentWidth = resized(squeezed.agent.width, 10, squeezed.agent.limits);
		const shown = at(1250, 860, { sidebarWidth: 400, agentWidth });
		expect(shown.agent.width).toBe(410);
		expect(shown.sidebar.width).toBe(312);
	});

	test("every size stays in its range", () => {
		expect(resized(248, -1000, { min: 200, max: 400 })).toBe(200);
		expect(resized(248, 1000, { min: 200, max: 400 })).toBe(400);
		expect(resized(400, -1000, { min: 340, max: 640 })).toBe(340);
		expect(resized(400, 1000, { min: 340, max: 640 })).toBe(640);
		// And not past what the window lets it reach.
		expect(resized(372, 20, at(900, 640).agent.limits)).toBe(372);
		expect(resized(372, -50, at(900, 640).agent.limits)).toBe(340);
		expect(sizeOf("agent", "min")).toBe(340);
		expect(sizeOf("agent", "default")).toBe(400);
		expect(sizeOf("agent", "max")).toBe(640);
		expect(sizeOf("dock", "max", 796)).toBe(477);
	});

	test("the divider's limits are what the window lets it reach", () => {
		// At 900 the canvas has nothing to spare and the sidebar is a sheet: the agent panel cannot grow.
		expect(at(900, 640).agent.limits).toEqual({ min: 340, max: 372 });
		// Wide: the agent panel can grow into the canvas's slack and what the sidebar can give.
		const wide = at(1360, 860);
		expect(wide.agent.limits.max).toBe(
			Math.min(640, 400 + (664 - 480) + (248 - 200)),
		);
		expect(wide.sidebar.limits.max).toBe(Math.min(400, 248 + (664 - 480)));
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
		agentSide: "left",
		main: "agent",
		sidebarView: "tools",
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
		writeLayout(
			"p2",
			{ ...custom, agentSide: "right", sidebarWidth: 210 },
			storage,
		);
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
				agentSide: "top",
				main: 7,
				sidebarView: 12,
			}),
		);
		expect(readLayout("p", storage)).toEqual({
			...DEFAULT_LAYOUT,
			sidebarWidth: 400,
			agentWidth: 340,
			inspectorWidth: 300,
			dockHeight: 120,
			agentOpen: false,
		});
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

test.describe("the status bar's narrowing", () => {
	const items: StatusMeasure[] = [
		{ id: "service", order: 0, width: 80 },
		{ id: "jobs", order: 1, width: 70 },
		{ id: "requests", order: 2, width: 90 },
		{ id: "runtime", order: 3, width: 150 },
		{ id: "permissions", order: 4, width: 110 },
		{ id: "network", order: 5, width: 100 },
	];
	const total = items.reduce((sum, item) => sum + item.width, 0) + 5 * 12;

	test("everything fits in a wide bar and nothing is in More", () => {
		expect(fitStatusItems(total, items, 12, 56)).toEqual({
			visible: [
				"service",
				"jobs",
				"requests",
				"runtime",
				"permissions",
				"network",
			],
			more: [],
		});
	});

	test("items leave in the order network, permissions, runtime, jobs, into More", () => {
		const fit = (width: number) => fitStatusItems(width, items, 12, 56);
		// The narrowest bar at which each count of items has left: the width that just fits what is left, beside "More".
		const leftOf = (ids: string[]) =>
			ids.reduce(
				(sum, id) => sum + (items.find((i) => i.id === id)?.width ?? 0),
				0,
			) +
			12 * ids.length +
			56;
		const steps: [string[], string[]][] = [
			[["network"], ["service", "jobs", "requests", "runtime", "permissions"]],
			[
				["network", "permissions"],
				["service", "jobs", "requests", "runtime"],
			],
			[
				["network", "permissions", "runtime"],
				["service", "jobs", "requests"],
			],
			[
				["network", "permissions", "runtime", "jobs"],
				["service", "requests"],
			],
		];
		for (const [more, visible] of steps) {
			expect(fit(leftOf(visible)).more).toEqual(
				// Items keep their own order inside More.
				items.filter((i) => more.includes(i.id)).map((i) => i.id),
			);
			expect(fit(leftOf(visible) - 1).more.length).toBeGreaterThan(
				more.length - 1,
			);
		}
		// One pixel too few for everything: the network goes first.
		expect(fit(total - 1).more).toEqual(["network"]);
		// The requests waiting and the service's state always stay, however narrow the bar.
		expect(fit(10).visible).toEqual(["service", "requests"]);
		expect(fit(10).more).toEqual(["jobs", "runtime", "permissions", "network"]);
	});

	test("the items keep their own order when some are in More", () => {
		const shuffled = [
			items[3],
			items[0],
			items[5],
			items[2],
			items[4],
			items[1],
		];
		expect(fitStatusItems(300, shuffled, 12, 56).visible).toEqual([
			"service",
			"requests",
		]);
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
			["explorer", "Mod+Shift+E"],
			["search", "Mod+Shift+F"],
		]);
		expect(TOGGLE_KEYS).toEqual({
			sidebar: "Mod+B",
			dock: "Mod+J",
			inspector: "Mod+I",
			agent: "Mod+Shift+A",
		});
		// The keys on the rail's buttons are those that are registered.
		for (const [id, keys] of Object.entries(VIEW_KEYS))
			expect(SHELL_KEYS.find((k) => k.id === id)?.keys).toBe(keys);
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
