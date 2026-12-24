// The regions of the workspace shell at /?shell: the toggles and their keys, the landmarks, F6, the sidebar as a sheet from
// the rail (868 to 1179), the narrow layouts (below 868 and below 720), the inspector over the viewer's body, and the
// layout kept for each project. Where the pointer is not the point, a test uses the keyboard alone.
import { expect, type Page, test } from "@playwright/test";
import { DEFAULT_LAYOUT } from "../src/workspace/layout";
import {
	box,
	DEV,
	divider,
	focusedIn,
	layoutKey,
	MOD,
	openShell,
	region,
	resizeTo,
	settle,
	storedLayout,
	toggle,
	widthOf,
	windowScrolls,
} from "./shell-page";

test.use({ baseURL: DEV });

const topbar = (page: Page) => region(page, "topbar");
const button = (page: Page, name: string | RegExp) =>
	topbar(page).getByRole("button", { name, exact: typeof name === "string" });

/** The Agent half of the Canvas | Agent switch, and not the agent panel's own buttons. */
const agentPart = (page: Page) =>
	page
		.getByRole("group", { name: "Canvas or agent" })
		.getByRole("button", { name: /^Agent/ });

/** The inspector's toggle: in the toolbar of the viewer, in the tab group it belongs to. */
const inspectorToggle = (page: Page) =>
	page.locator('[data-tab-group] [data-toggle="inspector"]');

/** Where focus is: the region it is in, and a name for the element. */

async function focusAt(page: Page) {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === document.body) return null;
		const name =
			el.getAttribute("aria-label") ??
			el.getAttribute("placeholder") ??
			el.textContent?.trim().slice(0, 40) ??
			"";
		return {
			region: el.closest<HTMLElement>("[data-region]")?.dataset.region ?? null,
			name,
		};
	});
}

test.describe("toggles for the sidebar, the dock, the inspector and the agent panel", () => {
	const toggles = [
		{ name: "sidebar", label: "Sidebar", key: "B", on: true, width: 248 },
		{ name: "dock", label: "Dock", key: "J", on: false },
		{ name: "inspector", label: "Inspector", key: "I", on: false },
		{
			name: "agent",
			label: "Agent panel",
			key: "Shift+A",
			on: true,
			width: 400,
		},
	] as const;

	test("pressed-state buttons, named for the region they open: three in the top bar, and the inspector's in the viewer's toolbar", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		for (const t of toggles) {
			const el =
				t.name === "inspector" ? inspectorToggle(page) : button(page, t.label);
			await expect(el, t.name).toBeVisible();
			await expect(el, t.name).toHaveAttribute("aria-pressed", String(t.on));
			await expect(el, t.name).toHaveAttribute("data-toggle", t.name);
			await expect(el, t.name).toHaveAccessibleName(t.label);
		}
		// The top bar has three; the inspector's is not among them.
		await expect(topbar(page).locator("[data-toggle]")).toHaveCount(3);
		await expect(topbar(page).locator('[data-toggle="inspector"]')).toHaveCount(
			0,
		);
		// It is in the viewer's toolbar, which is above the viewer's body and in its tab group.
		const group = page.locator("[data-tab-group]");
		await expect(group.locator('[data-toggle="inspector"]')).toHaveCount(1);
		const at = await inspectorToggle(page).boundingBox();
		const body = await page.locator("[data-viewer-body]").boundingBox();
		expect((at?.y ?? 0) + (at?.height ?? 0)).toBeLessThanOrEqual(body?.y ?? 0);
	});

	for (const t of toggles) {
		test(`${t.name}: the button opens and closes it, and the key does the same`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860 });
			const el =
				t.name === "inspector" ? inspectorToggle(page) : button(page, t.label);
			const shown = async () => (await box(page, t.name)) !== null;
			expect(await shown()).toBe(t.on);
			await el.click();
			expect(await shown()).toBe(!t.on);
			await expect(el).toHaveAttribute("aria-pressed", String(!t.on));
			await el.click();
			expect(await shown()).toBe(t.on);
			await expect(el).toHaveAttribute("aria-pressed", String(t.on));
			// The key, from the canvas.
			await page.keyboard.press(`${MOD}+${t.key}`);
			expect(await shown()).toBe(!t.on);
			await expect(el).toHaveAttribute("aria-pressed", String(!t.on));
			await page.keyboard.press(`${MOD}+${t.key}`);
			expect(await shown()).toBe(t.on);
			expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
		});
	}

	test("the inspector's toggle focuses the viewer's tab group, whether or not the pointer focused the button", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		// Focus is elsewhere: in the agent panel's composer. WebKit does not focus a button that a pointer presses, so the click is
		// delivered without focusing it.
		await page.getByLabel("Stand-in composer").focus();
		await inspectorToggle(page).dispatchEvent("click");
		await expect(region(page, "inspector")).toBeVisible();
		await expect(inspectorToggle(page)).toBeFocused();
		expect(
			await page.evaluate(() =>
				Boolean(document.activeElement?.closest("[data-tab-group]")),
			),
		).toBe(true);
		// And closing it does the same.
		await page.getByLabel("Stand-in composer").focus();
		await inspectorToggle(page).dispatchEvent("click");
		await expect(region(page, "inspector")).toBeHidden();
		await expect(inspectorToggle(page)).toBeFocused();
	});

	test("with no viewer open the key has nothing to open", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860, holds: "start" });
		await expect(inspectorToggle(page)).toHaveCount(0);
		await page.keyboard.press(`${MOD}+I`);
		expect(await box(page, "inspector")).toBeNull();
		expect((await storedLayout(page))?.inspectorOpen ?? false).toBe(false);
	});

	test("with no inspector view there is no toggle in the toolbar", async ({
		page,
	}) => {
		await openShell(page, {
			width: 1360,
			height: 860,
			hosted: ["sidebar", "dock", "agent"],
		});
		await expect(inspectorToggle(page)).toHaveCount(0);
		await page.keyboard.press(`${MOD}+I`);
		expect(await box(page, "inspector")).toBeNull();
	});

	test("a region that is closed takes no room, and comes back with the size it had", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await divider(page, "sidebar").focus();
		await page.keyboard.press("ArrowRight");
		expect(await widthOf(page, "sidebar")).toBe(264);
		await page.keyboard.press(`${MOD}+B`);
		expect(await box(page, "sidebar")).toBeNull();
		expect(await widthOf(page, "canvas")).toBe(1360 - 48 - 400);
		await page.keyboard.press(`${MOD}+Shift+A`);
		expect(await box(page, "agent")).toBeNull();
		expect(await widthOf(page, "canvas")).toBe(1360 - 48);
		await page.keyboard.press(`${MOD}+B`);
		await page.keyboard.press(`${MOD}+Shift+A`);
		expect(await widthOf(page, "sidebar")).toBe(264);
		expect(await widthOf(page, "agent")).toBe(400);
	});

	test("the keys work from a text field, and a region that closes with focus in it hands focus to its toggle", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.getByLabel("Stand-in composer").focus();
		await page.keyboard.type("a message");
		await page.keyboard.press(`${MOD}+Shift+A`);
		expect(await box(page, "agent")).toBeNull();
		// Focus is not lost to the page: it is on the button that opened what has closed.
		await expect(button(page, "Agent panel")).toBeFocused();
		await page.keyboard.press(`${MOD}+Shift+A`);
		// What was typed is kept: the region is closed, not gone.
		await expect(page.getByLabel("Stand-in composer")).toHaveValue("a message");
		// The search field is a text field too.
		await page.getByRole("textbox", { name: "Search", exact: true }).focus();
		await page.keyboard.press(`${MOD}+J`);
		expect(await box(page, "dock")).not.toBeNull();
	});

	test("the key does not type into a field", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.getByLabel("Stand-in composer").focus();
		await page.keyboard.press(`${MOD}+B`);
		await expect(page.getByLabel("Stand-in composer")).toHaveValue("");
	});
});

test.describe("keys that reach Studio from an editor and from a terminal", () => {
	const isMac = (page: Page) =>
		page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));

	test("F6 and the Mod+Shift key always do; Mod+B and Mod+I stay with an editor that binds them, and every other key reaches Studio", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		// The mark is on a wrapper and focus is on the field inside it, as in a real editor.
		await expect(page.getByLabel("Stand-in editor")).not.toHaveAttribute(
			"data-key-scope",
		);
		await page.getByLabel("Stand-in editor").focus();
		await page.keyboard.press(`${MOD}+B`);
		await page.keyboard.press(`${MOD}+I`);
		// The editor has them: nothing opened or closed.
		expect(await box(page, "sidebar")).not.toBeNull();
		expect(await box(page, "inspector")).toBeNull();
		// Mod+J is not one of the keys it names: it reaches Studio from inside the editor and opens the dock.
		await page.keyboard.press(`${MOD}+J`);
		await expect(region(page, "dock")).toBeVisible();
		await page.keyboard.press(`${MOD}+J`);
		await expect(region(page, "dock")).toBeHidden();
		expect(await box(page, "dock")).toBeNull();
		// Every combination of Mod with Shift, and F6, reach Studio.
		await page.keyboard.press(`${MOD}+Shift+A`);
		expect(await box(page, "agent")).toBeNull();
		await page.getByLabel("Stand-in editor").focus();
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).not.toBe("canvas");
		// From the page, outside the editor, the same keys work.
		await page.keyboard.press(`${MOD}+B`);
		expect(await box(page, "sidebar")).toBeNull();
	});

	test("an editor that names no keys keeps none of them", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.evaluate(() =>
			document
				.querySelector("[data-key-scope=editor]")
				?.removeAttribute("data-key-binds"),
		);
		await page.getByLabel("Stand-in editor").focus();
		await page.keyboard.press(`${MOD}+B`);
		expect(await box(page, "sidebar")).toBeNull();
	});

	test("an entry that Studio cannot read is ignored and reported, the others count, and the keys that always reach Studio cannot be named away", async ({
		page,
	}) => {
		const said: string[] = [];
		page.on("console", (message) => {
			if (message.type() === "error") said.push(message.text());
		});
		page.on("pageerror", (error) => said.push(`thrown: ${error.message}`));
		await openShell(page, { width: 1360, height: 860 });
		// Headings and lists in a document editor use the first two; the next is a spelling of another library.
		await page
			.locator("[data-key-scope=editor]")
			.evaluate((el) =>
				el.setAttribute(
					"data-key-binds",
					"Mod+Alt+1 Mod+Shift+7 Mod-j\n Mod+B  F6 Mod+Shift+A",
				),
			);
		const editor = page.getByLabel("Stand-in editor");
		await editor.focus();
		await page.keyboard.press(`${MOD}+J`);
		await expect(region(page, "dock")).toBeVisible();
		await page.keyboard.press(`${MOD}+J`);
		await expect(region(page, "dock")).toBeHidden();
		// Readable, and named: the editor's.
		await page.keyboard.press(`${MOD}+B`);
		await expect(region(page, "sidebar")).toBeVisible();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(region(page, "agent")).toBeHidden();
		await editor.focus();
		await page.keyboard.press("F6");
		await expect(editor).not.toBeFocused();
		// Each once, however many keys were pressed.
		expect(said.map((text) => /"([^"]+)" is ignored/.exec(text)?.[1])).toEqual([
			"Mod+Alt+1",
			"Mod+Shift+7",
			"Mod-j",
		]);
	});

	test("a terminal keeps every key but F6 and the Mod+Shift keys; on macOS the Command keys stay Studio's", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+J`);
		await page.getByRole("tab", { name: "Stand-in tab" }).click();
		await page.getByLabel("Stand-in terminal").focus();
		const mac = await isMac(page);
		await page.keyboard.press(`${MOD}+B`);
		// On macOS Command+B is Studio's, elsewhere Control+B is the shell's.
		expect((await box(page, "sidebar")) === null).toBe(mac);
		await page.getByLabel("Stand-in terminal").focus();
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).toBe("agent");
		await page.getByLabel("Stand-in terminal").focus();
		await page.keyboard.press(`${MOD}+Shift+A`);
		expect(await box(page, "agent")).toBeNull();
	});
});

test.describe("each region is a named landmark", () => {
	test("eight regions, each with its name", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+I`);
		await page.keyboard.press(`${MOD}+J`);
		const named = [
			["region", "Top bar"],
			["navigation", "Sidebar views"],
			["complementary", "Sidebar"],
			["main", "Canvas"],
			["region", "Inspector"],
			["region", "Dock"],
			["complementary", "Agent panel"],
			["region", "Status bar"],
		] as const;
		for (const [role, name] of named)
			await expect(
				page.getByRole(role, { name, exact: true }),
				`${role} ${name}`,
			).toHaveCount(1);
	});
});

test.describe("F6 and Shift+F6", () => {
	const order = [
		"topbar",
		"sidebar",
		"canvas",
		"inspector",
		"dock",
		"agent",
		"status",
	];

	async function visit(page: Page, times: number, key = "F6") {
		const seen: (string | null)[] = [];
		for (let i = 0; i < times; i++) {
			await page.keyboard.press(key);
			seen.push((await focusAt(page))?.region ?? null);
		}
		return seen;
	}

	test("move through the visible regions in reading order, and wrap", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+I`);
		await page.keyboard.press(`${MOD}+J`);
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		expect(await visit(page, 9)).toEqual([...order, "topbar", "sidebar"]);
		// And back.
		expect(await visit(page, 8, "Shift+F6")).toEqual([
			"topbar",
			"status",
			"agent",
			"dock",
			"inspector",
			"canvas",
			"sidebar",
			"topbar",
		]);
	});

	test("skip a region that is not visible", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		// The inspector and the dock are closed by default.
		expect(await visit(page, 6)).toEqual([
			"topbar",
			"sidebar",
			"canvas",
			"agent",
			"status",
			"topbar",
		]);
		// A sidebar that is closed is still the sidebar's stop, and lands on the rail (below).
		await page.keyboard.press(`${MOD}+B`);
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).toBe("rail");
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).toBe("canvas");
	});

	test("the rail belongs to the sidebar's stop: with the sidebar open the stop is the sidebar, the rail is before it, and F6 goes on", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		await visit(page, 2);
		expect((await focusAt(page))?.region).toBe("sidebar");
		// The rail's buttons are before the sidebar's header in the order of Tab.
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Shift+Tab");
		expect((await focusAt(page))?.region).toBe("rail");
		// F6 from the rail is from the sidebar's stop: it goes on to the canvas.
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).toBe("canvas");
	});

	test("the stop on the rail is the view the sidebar shows, and not the rail's first", async ({
		page,
	}) => {
		for (const width of [1360, 1000]) {
			await openShell(page, {
				width,
				height: 860,
				stored: {
					[layoutKey("alpha")]: {
						version: 1,
						sidebarOpen: false,
						sidebarView: "tools",
					},
				},
			});
			await page.evaluate(() =>
				(document.activeElement as HTMLElement | null)?.blur(),
			);
			await page.keyboard.press("F6");
			await page.keyboard.press("F6");
			expect((await focusAt(page))?.region).toBe("rail");
			expect((await focusAt(page))?.name).toBe("Tools");
		}
	});

	test("with the sidebar closed the stop lands on the rail, on the view the sidebar shows, and keeps the person's own place", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+B`);
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		expect(await visit(page, 6)).toEqual([
			"topbar",
			"rail",
			"canvas",
			"agent",
			"status",
			"topbar",
		]);
		// Shift+F6 from the canvas comes back to it, on Explorer, which the sidebar would show.
		await page.keyboard.press("F6");
		await page.keyboard.press("F6");
		await page.keyboard.press("Shift+F6");
		expect((await focusAt(page))?.region).toBe("rail");
		expect((await focusAt(page))?.name).toBe("Explorer");
		// The person goes to Tools; away and back, it is Tools.
		await page.getByRole("button", { name: "Tools" }).focus();
		await page.keyboard.press("F6");
		await page.keyboard.press("Shift+F6");
		expect((await focusAt(page))?.name).toBe("Tools");
	});

	for (const width of [1000, 720]) {
		test(`the rail is the stop at ${width} px, where the sidebar is a sheet that is shut`, async ({
			page,
		}) => {
			await openShell(page, { width, height: 800 });
			await page.evaluate(() =>
				(document.activeElement as HTMLElement | null)?.blur(),
			);
			const seen = await visit(page, width === 1000 ? 5 : 4);
			expect(seen).toEqual(
				width === 1000
					? ["topbar", "rail", "canvas", "agent", "status"]
					: ["topbar", "rail", "canvas", "status"],
			);
		});
	}

	test("below 720 the rail is folded into the menu and F6 has no stop for it", async ({
		page,
	}) => {
		await openShell(page, { width: 700, height: 800 });
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		expect(await visit(page, 4)).toEqual([
			"topbar",
			"canvas",
			"status",
			"topbar",
		]);
	});

	test("a region with no element is not a stop: on Start, with the inspector left open, F6 goes all the way round", async ({
		page,
	}) => {
		await openShell(page, {
			width: 1360,
			height: 860,
			holds: "start",
			stored: { [layoutKey("alpha")]: { version: 1, inspectorOpen: true } },
		});
		// The inspector is open in storage and has nowhere to be drawn: there is no viewer.
		await expect(region(page, "inspector")).toHaveCount(0);
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		const around = ["topbar", "sidebar", "canvas", "agent", "status"];
		expect(await visit(page, 7)).toEqual([...around, "topbar", "sidebar"]);
		expect(await visit(page, 7, "Shift+F6")).toEqual([
			"topbar",
			"status",
			"agent",
			"canvas",
			"sidebar",
			"topbar",
			"status",
		]);
		// With a viewer open the inspector is a stop again.
		await openShell(page, {
			width: 1360,
			height: 860,
			stored: { [layoutKey("alpha")]: { version: 1, inspectorOpen: true } },
		});
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		expect(await visit(page, 7)).toEqual([
			"topbar",
			"sidebar",
			"canvas",
			"inspector",
			"agent",
			"status",
			"topbar",
		]);
	});

	test("land on a sensible element of each region", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+I`);
		await page.keyboard.press(`${MOD}+J`);
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		const landed: Record<string, string> = {};
		for (let i = 0; i < order.length; i++) {
			await page.keyboard.press("F6");
			const at = await focusAt(page);
			landed[at?.region ?? "?"] = at?.name ?? "";
		}
		expect(landed).toEqual({
			// The project switcher, the first control of the bar.
			topbar: "Project alpha",
			// The first thing in the list, not the header's menu.
			sidebar: "A folder",
			canvas: "Stand-in tool",
			inspector: "Stand-in inspector control",
			// The open tab of the dock.
			dock: "Jobs",
			// Where a person writes.
			agent: "Stand-in composer",
			status: "Service, ready",
		});
	});

	test("return to where focus was in a region, not to its start", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.getByRole("button", { name: "Resource 7", exact: true }).focus();
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).toBe("canvas");
		await page.keyboard.press("Shift+F6");
		expect(await focusAt(page)).toEqual({
			region: "sidebar",
			name: "Resource 7",
		});
	});

	test("work from inside a text field", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.getByLabel("Stand-in composer").focus();
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).toBe("status");
		await page.keyboard.press("Shift+F6");
		expect((await focusAt(page))?.region).toBe("agent");
	});

	test("with the agent panel on the left it comes before the sidebar", async ({
		page,
	}) => {
		await openShell(page, {
			width: 1360,
			height: 860,
			stored: {
				[layoutKey("alpha")]: { ...DEFAULT_LAYOUT, agentSide: "left" },
			},
		});
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		expect(await visit(page, 6)).toEqual([
			"topbar",
			"agent",
			"sidebar",
			"canvas",
			"status",
			"topbar",
		]);
		// The columns follow: the rail, the agent panel, the sidebar, the canvas.
		const x = async (n: "rail" | "agent" | "sidebar" | "canvas") =>
			(await box(page, n))?.x ?? -1;
		expect(await x("rail")).toBe(0);
		expect(await x("agent")).toBe(48);
		expect(await x("sidebar")).toBe(48 + 400);
		expect(await x("canvas")).toBe(48 + 400 + 248);
		expect(await widthOf(page, "canvas")).toBe(664);
		// Its divider is on its right edge.
		const d = await divider(page, "agent").boundingBox();
		const a = await box(page, "agent");
		expect((d?.x ?? 0) + (d?.width ?? 0) / 2).toBeCloseTo(
			(a?.x ?? 0) + (a?.width ?? 0) - 0.5,
			1,
		);
		await divider(page, "agent").focus();
		await page.keyboard.press("ArrowRight");
		expect(await widthOf(page, "agent")).toBe(416);
	});
});

test.describe("868 to 1179: the sidebar is a sheet from the rail", () => {
	const open = (page: Page) => openShell(page, { width: 1000, height: 700 });
	const sheet = (page: Page) =>
		page.getByRole("dialog", { name: "Sidebar", exact: true });
	const rail = (page: Page, name: string) =>
		region(page, "rail").getByRole("button", { name, exact: true });

	test("the rail opens it, it takes focus, Escape closes it and returns focus to the rail", async ({
		page,
	}) => {
		await open(page);
		expect(await box(page, "sidebar")).toBeNull();
		await rail(page, "Explorer").focus();
		await page.keyboard.press("Enter");
		await expect(sheet(page)).toBeVisible();
		await expect(sheet(page)).toHaveAttribute("aria-modal", "true");
		await expect(rail(page, "Explorer")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		// It takes focus: the first thing in the list.
		await expect.poll(() => focusedIn(page, "sidebar")).toBe(true);
		expect(await focusAt(page)).toEqual({
			region: "sidebar",
			name: "A folder",
		});
		await settle(page);
		// It is a sheet from the left, 248 wide, from the rail's edge.
		const b = await box(page, "sidebar");
		expect(b?.x).toBe(48);
		expect(b?.width).toBe(248);
		// It lies over the canvas and takes none of its room.
		expect(await widthOf(page, "canvas")).toBe(1000 - 48 - 400);
		await page.keyboard.press("Escape");
		await expect(sheet(page)).toBeHidden();
		await expect(rail(page, "Explorer")).toBeFocused();
		await expect(rail(page, "Explorer")).toHaveAttribute(
			"aria-pressed",
			"false",
		);
	});

	test("opening a resource closes it; expanding a folder and searching do not", async ({
		page,
	}) => {
		await open(page);
		await rail(page, "Explorer").click();
		await expect(sheet(page)).toBeVisible();
		// Expanding a folder.
		await sheet(page).getByRole("button", { name: "A folder" }).click();
		await expect(sheet(page).getByText("In the folder 1")).toBeVisible();
		await expect(sheet(page)).toBeVisible();
		// Searching: another view of the sidebar, still in the sheet, and typing in it.
		await rail(page, "Search").click();
		await expect(sheet(page)).toBeVisible();
		await sheet(page).getByLabel("Search the project").fill("Match 1");
		await expect(sheet(page)).toBeVisible();
		await expect(sheet(page).getByText("Match 12")).toBeVisible();
		// Opening a resource closes it.
		await rail(page, "Explorer").click();
		await sheet(page)
			.getByRole("button", { name: "Resource 3", exact: true })
			.click();
		await expect(sheet(page)).toBeHidden();
		// The view that opened it is kept, closed, and says what was opened.
		await expect(page.locator("[data-opened]")).toHaveText(
			"Opened: Resource 3",
		);
	});

	test("the scrim, the toggle and the key close and open it", async ({
		page,
	}) => {
		await open(page);
		await button(page, "Sidebar").click();
		await expect(sheet(page)).toBeVisible();
		await expect(button(page, "Sidebar")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await button(page, "Sidebar").click();
		await expect(sheet(page)).toBeHidden();
		await page.keyboard.press(`${MOD}+B`);
		await expect(sheet(page)).toBeVisible();
		// A pointer on the canvas, outside the sheet, closes it.
		await page.mouse.click(900, 400);
		await expect(sheet(page)).toBeHidden();
		await page.keyboard.press(`${MOD}+B`);
		await page.keyboard.press(`${MOD}+B`);
		await expect(sheet(page)).toBeHidden();
	});

	test("focus stays in the sheet while it is open", async ({ page }) => {
		await open(page);
		await rail(page, "Explorer").click();
		await expect(sheet(page)).toBeVisible();
		const where: (string | null)[] = [];
		for (let i = 0; i < 60; i++) {
			await page.keyboard.press("Tab");
			where.push((await focusAt(page))?.region ?? null);
		}
		// The rail's buttons lie beside the sheet and are in its group of controls; the page behind it is not reached.
		expect(new Set(where.filter(Boolean))).toEqual(new Set(["sidebar"]));
		for (let i = 0; i < 60; i++) {
			await page.keyboard.press("Shift+Tab");
			where.push((await focusAt(page))?.region ?? null);
		}
		expect(new Set(where.filter(Boolean))).toEqual(new Set(["sidebar"]));
		// F6 does not take focus out of it either.
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).toBe("sidebar");
	});

	test("Tab from the last control of a sheet goes to its first, and Shift+Tab from the first to its last", async ({
		page,
	}) => {
		await open(page);
		await rail(page, "Explorer").click();
		await expect(sheet(page)).toBeVisible();
		const count = await page.evaluate(() => {
			const root = document.querySelector<HTMLElement>(
				'[data-region="sidebar"]',
			);
			const stops = [
				...(root?.querySelectorAll<HTMLElement>(
					'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]',
				) ?? []),
			].filter(
				(el) =>
					!el.matches(":disabled") &&
					el.tabIndex >= 0 &&
					el.getClientRects().length > 0 &&
					!el.closest("[hidden]"),
			);
			stops[0].setAttribute("data-t", "first");
			stops[stops.length - 1].setAttribute("data-t", "last");
			stops[stops.length - 1].focus();
			return stops.length;
		});
		expect(count).toBeGreaterThan(2);
		await expect(page.locator('[data-t="last"]')).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(page.locator('[data-t="first"]')).toBeFocused();
		await page.keyboard.press("Shift+Tab");
		await expect(page.locator('[data-t="last"]')).toBeFocused();
	});

	test("it closes by itself when the window grows to 1180 and the sidebar is docked", async ({
		page,
	}) => {
		await open(page);
		await rail(page, "Explorer").click();
		await expect(sheet(page)).toBeVisible();
		await resizeTo(page, 1300, 700);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		expect(await widthOf(page, "sidebar")).toBe(248);
		expect(await widthOf(page, "canvas")).toBe(1300 - 48 - 248 - 400);
	});

	test("the agent panel keeps its width at 1000 and gives way at 900", async ({
		page,
	}) => {
		await open(page);
		expect(await widthOf(page, "agent")).toBe(400);
		expect(await widthOf(page, "canvas")).toBe(552);
		await resizeTo(page, 900, 640);
		expect(await widthOf(page, "agent")).toBe(372);
		expect(await widthOf(page, "canvas")).toBe(480);
	});
});

test.describe("below 868: one main region at a time", () => {
	const sizes = { width: 780, height: 700 };
	const sheet = (page: Page, name: string) =>
		page.getByRole("dialog", { name, exact: true });

	test("the top bar holds a Canvas | Agent switch and the search becomes a button", async ({
		page,
	}) => {
		await openShell(page, sizes);
		const group = topbar(page).getByRole("group", { name: "Canvas or agent" });
		await expect(
			group.getByRole("button", { name: "Canvas", exact: true }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(group.getByRole("button", { name: /^Agent/ })).toHaveAttribute(
			"aria-pressed",
			"false",
		);
		await expect(
			topbar(page).getByRole("button", { name: "Search", exact: true }),
		).toBeVisible();
		await expect(
			topbar(page).getByRole("textbox", { name: "Search" }),
		).toHaveCount(0);
		// The agent panel has no toggle: the switch is its door.
		await expect(toggle(page, "agent")).toHaveCount(0);
	});

	test("the switch shows one main region and keeps the state of the other", async ({
		page,
	}) => {
		await openShell(page, sizes);
		expect(await widthOf(page, "canvas")).toBe(780 - 48);
		expect(await box(page, "agent")).toBeNull();
		// State in the canvas: a scrolled body. State in the agent panel: what is typed.
		await page.locator("[data-viewer-scroll]").evaluate((el) => {
			el.scrollTop = 300;
		});
		await agentPart(page).click();
		await expect(agentPart(page)).toHaveAttribute("aria-pressed", "true");
		expect(await box(page, "canvas")).toBeNull();
		expect(await widthOf(page, "agent")).toBe(780 - 48);
		await page.getByLabel("Stand-in composer").fill("half a message");
		await page.getByRole("button", { name: "Canvas", exact: true }).click();
		expect(await box(page, "agent")).toBeNull();
		expect(
			await page.locator("[data-viewer-scroll]").evaluate((el) => el.scrollTop),
		).toBe(300);
		await agentPart(page).click();
		await expect(page.getByLabel("Stand-in composer")).toHaveValue(
			"half a message",
		);
	});

	test("a dot on Agent says why in the name of the switch's part", async ({
		page,
	}) => {
		await openShell(page, sizes);
		const agent = agentPart(page);
		await expect(agent).toHaveAccessibleName("Agent, a request is waiting");
		await expect(agent.locator("[data-slot=attention-dot]")).toBeVisible();
		await expect(
			page
				.getByRole("button", { name: "Canvas", exact: true })
				.locator("[data-slot=attention-dot]"),
		).toHaveCount(0);
	});

	test("the composer strip sits at the foot of the canvas and only there", async ({
		page,
	}) => {
		await openShell(page, sizes);
		const strip = page.locator("[data-slot=composer-strip]");
		await expect(strip).toBeVisible();
		const [s, c] = [await strip.boundingBox(), await box(page, "canvas")];
		expect((s?.y ?? 0) + (s?.height ?? 0)).toBe((c?.y ?? 0) + (c?.height ?? 0));
		await agentPart(page).click();
		await expect(strip).toBeHidden();
		// Wider windows have no strip.
		await resizeTo(page, 1000, 700);
		await expect(strip).toHaveCount(0);
	});

	test("the key for the agent panel switches", async ({ page }) => {
		await openShell(page, sizes);
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-main",
			"agent",
		);
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-main",
			"canvas",
		);
	});

	for (const [name, label] of [
		["sidebar", "Sidebar"],
		["inspector", "Inspector"],
		["dock", "Dock"],
	] as const) {
		test(`${name}: a sheet that takes focus, closes on Escape and returns focus to what opened it`, async ({
			page,
		}) => {
			await openShell(page, sizes);
			const opener = toggle(page, name);
			await opener.focus();
			await page.keyboard.press("Enter");
			await expect(sheet(page, label)).toBeVisible();
			await expect(sheet(page, label)).toHaveAttribute("aria-modal", "true");
			await expect.poll(() => focusedIn(page, name)).toBe(true);
			await expect(opener).toHaveAttribute("aria-pressed", "true");
			// It is a sheet over the main region: from the left, from the right or from the foot.
			await settle(page);
			const b = await box(page, name);
			if (name === "sidebar") expect(b?.x).toBe(48);
			if (name === "inspector") expect((b?.x ?? 0) + (b?.width ?? 0)).toBe(780);
			if (name === "dock")
				expect((b?.y ?? 0) + (b?.height ?? 0)).toBe(700 - 24);
			expect(await widthOf(page, "canvas")).toBe(780 - 48);
			await page.keyboard.press("Escape");
			await expect(sheet(page, label)).toBeHidden();
			await expect(opener).toBeFocused();
			await expect(opener).toHaveAttribute("aria-pressed", "false");
			// The sheet's own close button does the same.
			await opener.click();
			await expect(sheet(page, label)).toBeVisible();
			await sheet(page, label)
				.getByRole("button", { name: `Close ${label.toLowerCase()}` })
				.click();
			await expect(sheet(page, label)).toBeHidden();
			await expect(opener).toBeFocused();
		});
	}

	test("opening a resource from a sheet while Agent is shown switches to Canvas", async ({
		page,
	}) => {
		await openShell(page, sizes);
		await agentPart(page).click();
		await toggle(page, "sidebar").click();
		await expect(sheet(page, "Sidebar")).toBeVisible();
		await sheet(page, "Sidebar")
			.getByRole("button", { name: "Resource 4", exact: true })
			.click();
		await expect(sheet(page, "Sidebar")).toBeHidden();
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-main",
			"canvas",
		);
		// A sheet of the dock or the inspector shows over Canvas: it asks for it.
		await agentPart(page).click();
		await toggle(page, "dock").click();
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-main",
			"canvas",
		);
		await expect(sheet(page, "Dock")).toBeVisible();
	});

	test("Escape closes the topmost: a menu first, then the sheet under it", async ({
		page,
	}) => {
		await openShell(page, { width: 640, height: 700 });
		await toggle(page, "dock").click();
		await expect(sheet(page, "Dock")).toBeVisible();
		const more = region(page, "status").getByRole("button", {
			name: "More",
			exact: true,
		});
		await more.click();
		const menu = page.getByRole("menu", { name: "More" });
		await expect(menu).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(menu).toBeHidden();
		await expect(sheet(page, "Dock")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(sheet(page, "Dock")).toBeHidden();
	});

	test("the sidebar's sheet is no wider than the main region", async ({
		page,
	}) => {
		// 400 wide: the rail is folded and the top bar has only its menu button.
		await openShell(page, { width: 400, height: 700 });
		const menuButton = topbar(page).getByRole("button", {
			name: "Menu",
			exact: true,
		});
		await menuButton.click();
		await page.getByRole("menuitem", { name: "Explorer" }).click();
		await expect(sheet(page, "Sidebar")).toBeVisible();
		await settle(page);
		const b = await box(page, "sidebar");
		expect(b?.x).toBe(0);
		expect(b?.width).toBe(248);
		expect((b?.x ?? 0) + (b?.width ?? 0)).toBeLessThanOrEqual(400);
		expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
		await resizeTo(page, 320, 700);
		await settle(page);
		expect((await box(page, "sidebar"))?.width).toBeLessThanOrEqual(320);
	});

	test("a window of 320 px: nothing scrolls and the top bar fits", async ({
		page,
	}) => {
		await openShell(page, { width: 320, height: 512 });
		expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
		const fits = await topbar(page).evaluate(
			(el) => el.scrollWidth <= el.clientWidth,
		);
		expect(fits).toBe(true);
		await expect(
			topbar(page).getByRole("button", { name: "Menu", exact: true }),
		).toBeVisible();
	});
});

test.describe("below 720: the rail folds into a menu button", () => {
	const rail = (page: Page) => region(page, "rail");
	test("at 720 the rail is drawn; at 719 it is a menu button in the top bar", async ({
		page,
	}) => {
		await openShell(page, { width: 720, height: 700 });
		await expect(rail(page)).toBeVisible();
		await expect(
			topbar(page).getByRole("button", { name: "Menu", exact: true }),
		).toHaveCount(0);
		await resizeTo(page, 719, 700);
		expect(await box(page, "rail")).toBeNull();
		await expect(
			topbar(page).getByRole("button", { name: "Menu", exact: true }),
		).toBeVisible();
		expect(await widthOf(page, "canvas")).toBe(719);
	});

	test("the menu offers the sidebar's views and opens the sheet on the one chosen", async ({
		page,
	}) => {
		await openShell(page, { width: 640, height: 700 });
		const menuButton = topbar(page).getByRole("button", {
			name: "Menu",
			exact: true,
		});
		await menuButton.focus();
		await page.keyboard.press("Enter");
		const menu = page.getByRole("menu", { name: "Menu" });
		await expect(menu).toBeVisible();
		await expect(menu.getByRole("menuitem")).toHaveText([
			"Explorer",
			"Tools",
			"Search",
		]);
		await menu.getByRole("menuitem", { name: "Tools" }).click();
		const sheet = page.getByRole("dialog", { name: "Sidebar", exact: true });
		await expect(sheet).toBeVisible();
		await expect(sheet.getByText("Stand-in: Tools.")).toBeVisible();
		await expect.poll(() => focusedIn(page, "sidebar")).toBe(true);
		await page.keyboard.press("Escape");
		await expect(sheet).toBeHidden();
		await expect(menuButton).toBeFocused();
	});
});

test.describe("the rail's current view", () => {
	for (const width of [1180, 1360])
		test(`at ${width} px pressing it closes the sidebar, and pressing it again opens it`, async ({
			page,
		}) => {
			await openShell(page, { width, height: 860 });
			await expect(region(page, "sidebar")).toBeVisible();
			const current = page.getByRole("button", {
				name: "Explorer",
				exact: true,
			});
			await expect(current).toHaveAttribute("aria-pressed", "true");
			await current.click();
			await expect(region(page, "sidebar")).toBeHidden();
			expect((await storedLayout(page))?.sidebarOpen).toBe(false);
			await current.click();
			await expect(region(page, "sidebar")).toBeVisible();
			// Another view while it is open: the sidebar stays, and shows that one.
			await page.getByRole("button", { name: "Tools", exact: true }).click();
			await expect(region(page, "sidebar")).toBeVisible();
			expect((await storedLayout(page))?.sidebarView).toBe("tools");
		});
});

test.describe("the inspector's sheet is limited to the window", () => {
	test("at 400 px wide, with 640 stored, it is 400 px and the window does not scroll", async ({
		page,
	}) => {
		await openShell(page, {
			width: 400,
			height: 800,
			stored: {
				[layoutKey("alpha")]: { version: 1, inspectorWidth: 640 },
			},
		});
		await toggle(page, "inspector").first().click();
		await settle(page);
		const sheet = await box(page, "inspector");
		expect(sheet).not.toBeNull();
		expect(sheet?.x).toBeGreaterThanOrEqual(0);
		expect((sheet?.x ?? 0) + (sheet?.width ?? 0)).toBeLessThanOrEqual(400);
		expect(sheet?.width).toBeLessThanOrEqual(400);
		expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
	});
});

test.describe("the inspector over the viewer's body", () => {
	test("it takes focus, has a close button, closes with Escape and returns focus to its toggle", async ({
		page,
	}) => {
		await openShell(page, { width: 1280, height: 800 });
		const inspector = region(page, "inspector");
		await toggle(page, "inspector").click();
		await expect(inspector).toBeVisible();
		await expect(inspector).toHaveAttribute("data-over", "true");
		await expect(
			page.getByRole("button", { name: "Stand-in inspector control" }),
		).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(inspector).toBeHidden();
		await expect(toggle(page, "inspector")).toBeFocused();
		await expect(toggle(page, "inspector")).toHaveAttribute(
			"aria-pressed",
			"false",
		);
		// The close button.
		await toggle(page, "inspector").click();
		await expect(inspector).toBeVisible();
		await inspector.getByRole("button", { name: "Close inspector" }).click();
		await expect(inspector).toBeHidden();
		await expect(toggle(page, "inspector")).toBeFocused();
		// The key, with the keyboard alone.
		await page.keyboard.press(`${MOD}+I`);
		await expect(
			page.getByRole("button", { name: "Stand-in inspector control" }),
		).toBeFocused();
		await page.keyboard.press(`${MOD}+I`);
		await expect(inspector).toBeHidden();
		await expect(toggle(page, "inspector")).toBeFocused();
	});

	test("beside the viewer, it takes no focus", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await toggle(page, "inspector").click();
		await expect(region(page, "inspector")).toBeVisible();
		await expect(region(page, "inspector")).not.toHaveAttribute(
			"data-over",
			/.*/,
		);
		await expect(toggle(page, "inspector")).toBeFocused();
	});

	test("it is a divider's neighbour, 260 to 420 wide", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await toggle(page, "inspector").click();
		expect(await widthOf(page, "inspector")).toBe(300);
		await divider(page, "inspector").focus();
		await page.keyboard.press("Home");
		expect(await widthOf(page, "inspector")).toBe(260);
	});
});

test.describe("the status bar", () => {
	const items = [
		"service",
		"jobs",
		"requests",
		"runtime",
		"permissions",
		"network",
	];
	const bar = (page: Page) => region(page, "status");
	const present = async (page: Page) =>
		page.evaluate(() =>
			[
				...document.querySelectorAll<HTMLElement>(
					'[data-region="status"] [data-status-item]',
				),
			]
				.filter((el) => el.getClientRects().length > 0)
				.map((el) => el.dataset.statusItem as string),
		);

	test("its items, in their order, each a button with a name", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		expect(await present(page)).toEqual(items);
		for (const name of [
			"Service, ready",
			"Jobs, 2",
			"Requests, 1",
			"Runtime, Codex",
			"Permissions, Ask",
			"Network, Off",
		])
			await expect(
				bar(page).getByRole("button", { name, exact: true }),
			).toBeVisible();
		await expect(bar(page).getByRole("button", { name: "More" })).toHaveCount(
			0,
		);
	});

	test("items leave in the order network, permissions, runtime, jobs into More, and the bar never scrolls", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		const leaving = ["network", "permissions", "runtime", "jobs"];
		const seenGone: string[] = [];
		for (let width = 1000; width >= 320; width -= 8) {
			await resizeTo(page, width, 700);
			const shown = await present(page);
			const gone = leaving.filter((i) => !shown.includes(i));
			// Requests waiting and the service always stay.
			expect(shown, `${width}`).toContain("service");
			expect(shown, `${width}`).toContain("requests");
			// What is gone is a prefix of the leaving order.
			expect(gone, `${width}`).toEqual(leaving.slice(0, gone.length));
			for (const g of gone) if (!seenGone.includes(g)) seenGone.push(g);
			// More exists exactly when something has left, at the right end.
			const more = bar(page).getByRole("button", { name: "More", exact: true });
			if (gone.length === 0) await expect(more, `${width}`).toHaveCount(0);
			else {
				await expect(more, `${width}`).toBeVisible();
				const [m, b] = [
					await more.boundingBox(),
					await bar(page).boundingBox(),
				];
				expect((m?.x ?? 0) + (m?.width ?? 0), `${width}`).toBeCloseTo(
					(b?.x ?? 0) + (b?.width ?? 0) - 12,
					1,
				);
			}
			expect(await windowScrolls(page), `${width}`).toEqual({ x: 0, y: 0 });
			expect(
				await bar(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
				`${width}`,
			).toBe(true);
			expect(
				await bar(page).evaluate((el) =>
					[...el.querySelectorAll<HTMLElement>("[data-status-item]")].every(
						(b) =>
							b.getBoundingClientRect().right <=
							el.getBoundingClientRect().right + 0.5,
					),
				),
				`${width}`,
			).toBe(true);
		}
		// Over the whole sweep the items left in that order. Jobs, the last to leave, stays down to 320 px, where the
		// icons are small enough for the three that always stay and Jobs to fit; the model's tests take it out.
		expect(seenGone).toEqual(leaving.slice(0, seenGone.length));
		expect(seenGone.length).toBeGreaterThanOrEqual(3);
	});

	test("More lists what has left, with the counts", async ({ page }) => {
		await openShell(page, { width: 600, height: 700 });
		const more = bar(page).getByRole("button", { name: "More", exact: true });
		await expect(more).toBeVisible();
		const shown = await present(page);
		const hidden = items.filter((i) => !shown.includes(i));
		expect(hidden.length).toBeGreaterThan(0);
		await more.focus();
		await page.keyboard.press("Enter");
		const menu = page.getByRole("menu", { name: "More" });
		await expect(menu).toBeVisible();
		await expect(menu.getByRole("menuitem")).toHaveCount(hidden.length);
		const labels = {
			network: "Network",
			permissions: "Permissions",
			runtime: "Runtime",
			jobs: "Jobs",
		} as const;
		for (const id of hidden)
			await expect(
				menu.getByRole("menuitem", {
					name: new RegExp(labels[id as keyof typeof labels]),
				}),
			).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(more).toBeFocused();
	});

	for (const [width, iconsOnly] of [
		[480, false],
		[479, true],
		[320, true],
	] as const) {
		test(`at ${width} px ${iconsOnly ? "every item is an icon with its count" : "the items have their words"}`, async ({
			page,
		}) => {
			await openShell(page, { width, height: 700 });
			const shown = await present(page);
			expect(shown.length).toBeGreaterThanOrEqual(2);
			for (const id of shown) {
				const item = bar(page).locator(`[data-status-item="${id}"]`);
				const text = ((await item.textContent()) ?? "").trim();
				if (id === "more") continue;
				if (iconsOnly) {
					// The count is drawn; the words are not, and the name keeps them.
					expect(text, id).not.toMatch(
						/Service|Jobs|Requests|Runtime|Permissions|Network/,
					);
					expect(await item.getAttribute("aria-label"), id).toMatch(
						/Service|Jobs|Requests|Runtime|Permissions|Network/,
					);
					await expect(item.locator("svg")).toHaveCount(1);
				} else {
					expect(text, id).toMatch(
						/Service|Jobs|Requests|Runtime|Permissions|Network/,
					);
				}
			}
			expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
			expect(
				await bar(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
			).toBe(true);
			expect(
				await bar(page).evaluate((el) => el.hasAttribute("data-icons-only")),
			).toBe(iconsOnly);
		});
	}
});

test.describe("the layout of each project", () => {
	test("toggles and sizes persist, in the web view's storage under the project's key", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+J`);
		await page.keyboard.press(`${MOD}+B`);
		await divider(page, "agent").focus();
		await page.keyboard.press("ArrowLeft");
		const stored = await storedLayout(page);
		expect(stored).toMatchObject({
			version: 1,
			dockOpen: true,
			sidebarOpen: false,
			agentWidth: 416,
		});
		expect(
			await page.evaluate(() =>
				Object.keys(localStorage).filter((k) => k.startsWith("isd.layout.v2:")),
			),
		).toEqual(["isd.layout.v2:alpha"]);
		await page.reload();
		await expect(region(page, "canvas")).toBeVisible();
		expect(await box(page, "dock")).not.toBeNull();
		expect(await box(page, "sidebar")).toBeNull();
		expect(await widthOf(page, "agent")).toBe(416);
	});

	test("one project's layout never shows in another", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+J`);
		expect(await box(page, "dock")).not.toBeNull();
		await page.getByRole("button", { name: "Project alpha" }).click();
		await expect(
			page.getByRole("button", { name: "Project beta" }),
		).toBeVisible();
		// The other project has the defaults.
		expect(await box(page, "dock")).toBeNull();
		await page.keyboard.press(`${MOD}+B`);
		expect(await box(page, "sidebar")).toBeNull();
		await page.getByRole("button", { name: "Project beta" }).click();
		expect(await box(page, "dock")).not.toBeNull();
		expect(await box(page, "sidebar")).not.toBeNull();
		expect(await storedLayout(page, "alpha")).toMatchObject({
			dockOpen: true,
			sidebarOpen: true,
		});
		expect(await storedLayout(page, "beta")).toMatchObject({
			dockOpen: false,
			sidebarOpen: false,
		});
	});

	test("a damaged value, an older version and sizes out of range each give a usable layout", async ({
		page,
	}) => {
		await openShell(page, {
			width: 1360,
			height: 860,
			stored: { [layoutKey("alpha")]: "{ this is not json" },
		});
		expect(await widthOf(page, "sidebar")).toBe(248);
		expect(await widthOf(page, "canvas")).toBe(664);
		await openShell(page, {
			width: 1360,
			height: 860,
			stored: {
				[layoutKey("alpha")]: { version: 0, sidebarWidth: 300, dockOpen: true },
			},
		});
		expect(await widthOf(page, "sidebar")).toBe(248);
		expect(await box(page, "dock")).toBeNull();
		await openShell(page, {
			width: 1360,
			height: 860,
			stored: {
				[layoutKey("alpha")]: {
					...DEFAULT_LAYOUT,
					sidebarWidth: 5000,
					agentWidth: -3,
					dockOpen: true,
					dockHeight: 99999,
				},
			},
		});
		expect(await widthOf(page, "sidebar")).toBe(400);
		expect(await widthOf(page, "agent")).toBe(340);
		const dock = await box(page, "dock");
		expect(dock?.height).toBeLessThanOrEqual((860 - 64) * 0.6);
		expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
	});

	test("Reset layout forgets what was set for this project and no other", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+J`);
		await divider(page, "sidebar").focus();
		await page.keyboard.press("End");
		expect(await widthOf(page, "sidebar")).toBe(400);
		await page.getByRole("button", { name: "Project alpha" }).click();
		await page.keyboard.press(`${MOD}+I`);
		await page.getByRole("button", { name: "Project beta" }).click();
		expect(await box(page, "dock")).not.toBeNull();
		await page
			.getByRole("button", { name: "Reset layout", exact: true })
			.click();
		expect(await box(page, "dock")).toBeNull();
		expect(await widthOf(page, "sidebar")).toBe(248);
		expect(await storedLayout(page, "alpha")).toBeNull();
		// The other project keeps what it had.
		expect(await storedLayout(page, "beta")).toMatchObject({
			inspectorOpen: true,
		});
	});
});

test.describe("the toggles say their keys as they are pressed on this platform", () => {
	const platforms = [
		{ platform: "MacIntel", mod: "Meta" },
		{ platform: "Win32", mod: "Control" },
		{ platform: "Linux x86_64", mod: "Control" },
	] as const;
	for (const { platform, mod } of platforms)
		test(`on ${platform}: ${mod}+B, ${mod}+J, ${mod}+I and ${mod}+Shift+A`, async ({
			page,
		}) => {
			await page.addInitScript((value) => {
				Object.defineProperty(navigator, "platform", { get: () => value });
			}, platform);
			await openShell(page, { width: 1360, height: 860 });
			for (const [name, keys] of [
				["sidebar", `${mod}+B`],
				["dock", `${mod}+J`],
				["inspector", `${mod}+I`],
				["agent", `${mod}+Shift+A`],
			] as const)
				await expect(toggle(page, name).first()).toHaveAttribute(
					"aria-keyshortcuts",
					keys,
				);
		});
});

test.describe("the layout is written when the person acts, and never otherwise", () => {
	// A count of the writes to the layout's storage: section 4's "only the person changes a stored size" and the rule that a
	// drag keeps nothing until the button is up.
	const count = async (page: Page) =>
		page.evaluate(() => (window as unknown as { writes: number }).writes);
	const watch = (page: Page) =>
		page.addInitScript(() => {
			(window as unknown as { writes: number }).writes = 0;
			const set = Storage.prototype.setItem;
			Storage.prototype.setItem = function (key: string, value: string) {
				if (key.startsWith("isd.layout"))
					(window as unknown as { writes: number }).writes += 1;
				return set.call(this, key, value);
			};
		});

	test("nothing is written on load", async ({ page }) => {
		await watch(page);
		await openShell(page, { width: 1360, height: 860 });
		await settle(page);
		expect(await count(page)).toBe(0);
	});

	test("nothing is written by a window that changes size, across every band", async ({
		page,
	}) => {
		await watch(page);
		await openShell(page, { width: 1360, height: 860 });
		for (const [w, h] of [
			[1000, 700],
			[700, 800],
			[500, 800],
			[320, 600],
			[1180, 700],
			[1920, 1080],
		] as const)
			await resizeTo(page, w, h);
		expect(await count(page)).toBe(0);
	});

	test("a drag writes nothing while the pointer moves and once when the button is up", async ({
		page,
	}) => {
		await watch(page);
		await openShell(page, { width: 1360, height: 860 });
		const b = await divider(page, "sidebar").boundingBox();
		if (!b) throw new Error("no divider");
		const x = b.x + b.width / 2;
		const y = b.y + b.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		for (let step = 1; step <= 20; step++) {
			await page.mouse.move(x + step * 3, y);
			expect(await count(page)).toBe(0);
		}
		await page.mouse.up();
		await expect.poll(() => count(page)).toBe(1);
		expect((await storedLayout(page))?.sidebarWidth).toBe(308);
	});

	test("a toggle writes once, and a key that moves a divider once", async ({
		page,
	}) => {
		await watch(page);
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+J`);
		await expect.poll(() => count(page)).toBe(1);
		await divider(page, "sidebar").focus();
		await page.keyboard.press("ArrowRight");
		await expect.poll(() => count(page)).toBe(2);
	});
});
