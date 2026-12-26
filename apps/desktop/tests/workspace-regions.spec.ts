// The regions of the workspace shell at /?shell: the toggles and their keys, the landmarks, F6, the sidebar that lies over the
// window (868 to 1179), the narrow layout (below 868), the inspector beside the viewer's body, and the layout kept for each
// project. Where the pointer is not the point, a test uses the keyboard alone.
import { expect, type Page, test } from "@playwright/test";
import { DEFAULT_LAYOUT } from "../src/workspace/layout";
import {
	actAs,
	box,
	choose,
	DEV,
	divider,
	focusedIn,
	layoutKey,
	MOD,
	messageField,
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

const titleRow = (page: Page) => region(page, "titlerow");
const button = (page: Page, name: string | RegExp) =>
	titleRow(page).getByRole("button", { name, exact: typeof name === "string" });

/** The Agent half of the Canvas | Agent switch, and not the agent panel's own buttons. */
const agentPart = (page: Page) =>
	page
		.getByRole("group", { name: "Canvas or agent" })
		.getByRole("button", { name: /^Agent/ });

/** The inspector's toggle: in the viewer's bar, in the tab group it belongs to. */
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

test.describe("toggles for the sidebar, the lower panel, the inspector and the agent panel", () => {
	const toggles = [
		{ name: "sidebar", label: "Sidebar", key: "B", on: true, width: 264 },
		{ name: "dock", label: "Terminal, Jobs, History", key: "J", on: false },
		{ name: "inspector", label: "Inspector", key: "I", on: false },
		{
			name: "agent",
			label: "Agent panel",
			key: "Shift+A",
			on: true,
			width: 400,
		},
	] as const;

	test("pressed-state buttons, named for the region they open: three in the title row, and the inspector's in the viewer's bar", async ({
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
		// The title row has three; the inspector's is not among them.
		await expect(titleRow(page).locator("[data-toggle]")).toHaveCount(3);
		await expect(
			titleRow(page).locator('[data-toggle="inspector"]'),
		).toHaveCount(0);
		// It is in the viewer's bar, which is above the viewer's body and in its tab group.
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

	test("with no viewer open the key has nothing to open", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860, holds: "start" });
		await expect(inspectorToggle(page)).toHaveCount(0);
		await page.keyboard.press(`${MOD}+I`);
		expect(await box(page, "inspector")).toBeNull();
		expect((await storedLayout(page))?.inspectorOpen ?? false).toBe(false);
	});

	test("with no inspector view there is no toggle in the bar", async ({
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
		expect(await widthOf(page, "sidebar")).toBe(280);
		await page.keyboard.press(`${MOD}+B`);
		expect(await box(page, "sidebar")).toBeNull();
		expect(await widthOf(page, "canvas")).toBe(1360 - 400);
		await page.keyboard.press(`${MOD}+Shift+A`);
		expect(await box(page, "agent")).toBeNull();
		expect(await widthOf(page, "canvas")).toBe(1360);
		await page.keyboard.press(`${MOD}+B`);
		await page.keyboard.press(`${MOD}+Shift+A`);
		expect(await widthOf(page, "sidebar")).toBe(280);
		expect(await widthOf(page, "agent")).toBe(400);
	});

	test("the keys work from a text field", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.getByLabel("Stand-in sidebar field").focus();
		await page.keyboard.press(`${MOD}+J`);
		expect(await box(page, "dock")).not.toBeNull();
	});

	test("the key does not type into a field", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await messageField(page).focus();
		await page.keyboard.press(`${MOD}+B`);
		await expect(messageField(page)).toHaveValue("");
	});
});

test.describe("keys that reach Studio from an editor and from a terminal", () => {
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

	for (const system of ["mac", "other"] as const)
		test(`a terminal keeps every key but F6 and the Mod+Shift keys, ${system === "mac" ? "and on macOS the Command keys, which are Studio's" : "on Windows and Linux the other Ctrl keys too"}`, async ({
			page,
		}) => {
			const mod = await actAs(page, system);
			await openShell(page, { width: 1360, height: 860 });
			await page.keyboard.press(`${mod}+J`);
			await page.getByRole("tab", { name: "Terminal" }).click();
			const terminal = page.getByLabel("Stand-in terminal");
			await terminal.focus();
			for (const [key, name] of [
				["B", "sidebar"],
				["J", "dock"],
			] as const) {
				await page.keyboard.press(`${mod}+${key}`);
				if (system === "mac") {
					await expect(region(page, name)).toBeHidden();
					await page.keyboard.press(`${mod}+${key}`);
				} else await expect(terminal).toBeFocused();
				await expect(region(page, name)).toBeVisible();
				await terminal.focus();
			}
			await page.keyboard.press("F6");
			expect((await focusAt(page))?.region).toBe("agent");
			await terminal.focus();
			await page.keyboard.press(`${mod}+Shift+A`);
			await expect(region(page, "agent")).toBeHidden();
		});
});

test.describe("each region is a named landmark", () => {
	test("six regions, each with its name", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.keyboard.press(`${MOD}+I`);
		await page.keyboard.press(`${MOD}+J`);
		const named = [
			["region", "Window"],
			["navigation", "Project"],
			["main", "Canvas"],
			["region", "Inspector"],
			["region", "Lower panel"],
			["complementary", "Agent panel"],
		] as const;
		for (const [role, name] of named)
			await expect(
				page.getByRole(role, { name, exact: true }),
				`${role} ${name}`,
			).toHaveCount(1);
	});
});

test.describe("F6 and Shift+F6", () => {
	const order = ["titlerow", "sidebar", "canvas", "inspector", "dock", "agent"];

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
		expect(await visit(page, 8)).toEqual([...order, "titlerow", "sidebar"]);
		// And back.
		expect(await visit(page, 7, "Shift+F6")).toEqual([
			"titlerow",
			"agent",
			"dock",
			"inspector",
			"canvas",
			"sidebar",
			"titlerow",
		]);
	});

	test("skip a region that is not visible", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		// The inspector and the lower panel are closed by default.
		expect(await visit(page, 5)).toEqual([
			"titlerow",
			"sidebar",
			"canvas",
			"agent",
			"titlerow",
		]);
		await page.keyboard.press(`${MOD}+B`);
		await page.keyboard.press(`${MOD}+Shift+A`);
		expect(await visit(page, 3)).toEqual(["canvas", "titlerow", "canvas"]);
	});

	for (const width of [1000, 720]) {
		test(`a sidebar that lies over the window is no stop while it is shut, at ${width} px`, async ({
			page,
		}) => {
			await openShell(page, { width, height: 800 });
			await page.evaluate(() =>
				(document.activeElement as HTMLElement | null)?.blur(),
			);
			expect(await visit(page, 3)).toEqual(
				width === 1000
					? ["titlerow", "canvas", "agent"]
					: ["titlerow", "canvas", "strip"],
			);
		});
	}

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
		const around = ["titlerow", "sidebar", "canvas", "agent"];
		expect(await visit(page, 6)).toEqual([...around, "titlerow", "sidebar"]);
		expect(await visit(page, 6, "Shift+F6")).toEqual([
			"titlerow",
			"agent",
			"canvas",
			"sidebar",
			"titlerow",
			"agent",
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
		expect(await visit(page, 6)).toEqual([
			"titlerow",
			"sidebar",
			"canvas",
			"inspector",
			"agent",
			"titlerow",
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
			// The first control of the row.
			titlerow: "Sidebar",
			// The first row of its first list: not the region's menu, the project's name or a section's heading.
			sidebar: "Agent 1 · Stand-in session, needs you",
			canvas: "Stand-in tool",
			inspector: "Stand-in inspector control",
			// The open tab of the lower panel.
			dock: "History",
			// What the agent waits for: the request's heading, and never one of its answers.
			agent: "Agent 1 (Codex) asks to run a command",
		});
	});

	test("land in the message field of an agent panel where nothing waits, and go back to where the person was", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860, agent: "working" });
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		await page.keyboard.press("Shift+F6");
		await expect(messageField(page)).toBeFocused();
		await region(page, "agent").getByRole("button", { name: "Stop" }).focus();
		await page.keyboard.press("F6");
		await page.keyboard.press("Shift+F6");
		expect(await focusAt(page)).toEqual({ region: "agent", name: "Stop" });
	});

	test("land on a request that waits, also for a person who was writing", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await messageField(page).focus();
		await page.keyboard.press("F6");
		await page.keyboard.press("Shift+F6");
		expect(await focusAt(page)).toEqual({
			region: "agent",
			name: "Agent 1 (Codex) asks to run a command",
		});
		// Enter there answers nothing.
		await page.keyboard.press("Enter");
		await page.keyboard.press("Space");
		await expect(
			region(page, "agent").getByRole("button", { name: "Allow once" }),
		).toBeVisible();
	});

	test("return to where focus was in a region, not to its start", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.getByRole("button", { name: "Resource 7, 31 nt" }).focus();
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).toBe("canvas");
		await page.keyboard.press("Shift+F6");
		expect(await focusAt(page)).toEqual({
			region: "sidebar",
			name: "Resource 7, 31 nt",
		});
	});

	test("work from inside a text field", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await messageField(page).focus();
		await page.keyboard.press("F6");
		expect((await focusAt(page))?.region).toBe("titlerow");
		await page.keyboard.press("Shift+F6");
		expect((await focusAt(page))?.region).toBe("agent");
	});
});

test.describe("868 to 1179: the sidebar lies over the window", () => {
	const open = (page: Page) => openShell(page, { width: 1000, height: 700 });
	const sheet = (page: Page) =>
		page.getByRole("dialog", { name: "Project", exact: true });

	test("its toggle opens it, it takes focus, Escape closes it and gives focus back", async ({
		page,
	}) => {
		await open(page);
		expect(await box(page, "sidebar")).toBeNull();
		const tool = page.getByRole("button", { name: "Stand-in tool" });
		await tool.focus();
		const at = await toggle(page, "sidebar").boundingBox();
		await toggle(page, "sidebar").click();
		await expect(sheet(page)).toBeVisible();
		await expect(sheet(page)).toHaveAttribute("aria-modal", "true");
		await expect(toggle(page, "sidebar")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		// It takes focus: the first row of its first list.
		await expect.poll(() => focusedIn(page, "sidebar")).toBe(true);
		expect(await focusAt(page)).toEqual({
			region: "sidebar",
			name: "Agent 1 · Stand-in session, needs you",
		});
		await settle(page);
		// 288 px from the left edge, as high as the window.
		expect(await box(page, "sidebar")).toEqual({
			x: 0,
			y: 0,
			width: 288,
			height: 700,
		});
		// The toggle stays at its place and above it: the same press closes it.
		expect(await toggle(page, "sidebar").boundingBox()).toEqual(at);
		// It lies over the canvas and takes none of its room.
		expect(await widthOf(page, "canvas")).toBe(1000 - 400);
		await page.keyboard.press("Escape");
		await expect(sheet(page)).toBeHidden();
		await expect(tool).toBeFocused();
		await expect(toggle(page, "sidebar")).toHaveAttribute(
			"aria-pressed",
			"false",
		);
	});

	test("opening a resource closes it; folding a section and a folder do not", async ({
		page,
	}) => {
		await open(page);
		await toggle(page, "sidebar").click();
		await expect(sheet(page)).toBeVisible();
		await sheet(page).getByRole("button", { name: "A folder" }).click();
		await expect(sheet(page).getByText("In the folder 1")).toBeVisible();
		await sheet(page)
			.getByRole("button", { name: "Sessions", exact: true })
			.click();
		await expect(
			sheet(page).getByText("Agent 1 · Stand-in session", { exact: true }),
		).toBeHidden();
		await expect(sheet(page)).toBeVisible();
		// Opening a resource closes it.
		await sheet(page).getByRole("button", { name: "Resource 3, 3D" }).click();
		await expect(sheet(page)).toBeHidden();
		await expect(page.locator("body")).toHaveAttribute(
			"data-opened",
			"Resource 3",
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
		await toggle(page, "sidebar").click();
		await expect(sheet(page)).toBeVisible();
		const where: (string | null)[] = [];
		for (let i = 0; i < 60; i++) {
			await page.keyboard.press("Tab");
			where.push((await focusAt(page))?.region ?? null);
		}
		// The page behind it is not reached, and neither is its own toggle, which lies above it: Escape and its close button do that.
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
		await toggle(page, "sidebar").click();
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
		await toggle(page, "sidebar").click();
		await expect(sheet(page)).toBeVisible();
		await resizeTo(page, 1300, 700);
		await expect(page.getByRole("dialog")).toHaveCount(0);
		expect(await widthOf(page, "sidebar")).toBe(264);
		expect(await widthOf(page, "canvas")).toBe(1300 - 264 - 400);
	});

	test("the agent panel keeps its width at 900 and gives way at 870", async ({
		page,
	}) => {
		await open(page);
		expect(await widthOf(page, "agent")).toBe(400);
		expect(await widthOf(page, "canvas")).toBe(600);
		await resizeTo(page, 900, 640);
		expect(await widthOf(page, "agent")).toBe(400);
		expect(await widthOf(page, "canvas")).toBe(500);
		await resizeTo(page, 870, 640);
		expect(await widthOf(page, "agent")).toBe(390);
		expect(await widthOf(page, "canvas")).toBe(480);
	});
});

test.describe("below 868: one main region at a time", () => {
	const sizes = { width: 780, height: 700 };
	const sheet = (page: Page, name: string) =>
		page.getByRole("dialog", { name, exact: true });

	test("the title row holds a Canvas | Agent switch in place of the agent panel's toggle", async ({
		page,
	}) => {
		await openShell(page, sizes);
		const group = titleRow(page).getByRole("group", {
			name: "Canvas or agent",
		});
		await expect(
			group.getByRole("button", { name: "Canvas", exact: true }),
		).toHaveAttribute("aria-pressed", "true");
		await expect(group.getByRole("button", { name: /^Agent/ })).toHaveAttribute(
			"aria-pressed",
			"false",
		);
		// The agent panel has no toggle: the switch is its door.
		await expect(toggle(page, "agent")).toHaveCount(0);
	});

	test("the switch shows one main region and keeps the state of the other", async ({
		page,
	}) => {
		await openShell(page, sizes);
		expect(await widthOf(page, "canvas")).toBe(780);
		expect(await box(page, "agent")).toBeNull();
		// State in the canvas: a scrolled body. State in the agent panel: what is typed.
		await page.locator("[data-viewer-scroll]").evaluate((el) => {
			el.scrollTop = 300;
		});
		await agentPart(page).click();
		await expect(agentPart(page)).toHaveAttribute("aria-pressed", "true");
		expect(await box(page, "canvas")).toBeNull();
		expect(await widthOf(page, "agent")).toBe(780);
		await messageField(page).fill("half a message");
		await page.getByRole("button", { name: "Canvas", exact: true }).click();
		expect(await box(page, "agent")).toBeNull();
		expect(
			await page.locator("[data-viewer-scroll]").evaluate((el) => el.scrollTop),
		).toBe(300);
		await agentPart(page).click();
		await expect(messageField(page)).toHaveValue("half a message");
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
		["sidebar", "Project"],
		["inspector", "Inspector"],
		["dock", "Lower panel"],
	] as const) {
		test(`${name}: a sheet that takes focus, closes on Escape and gives focus back: to its toggle for a person who had focus there, else to where the person was`, async ({
			page,
		}) => {
			await openShell(page, sizes);
			const opener = toggle(page, name);
			const tool = page.getByRole("button", { name: "Stand-in tool" });
			await opener.focus();
			await page.keyboard.press("Enter");
			await expect(sheet(page, label)).toBeVisible();
			await expect(sheet(page, label)).toHaveAttribute("aria-modal", "true");
			await expect.poll(() => focusedIn(page, name)).toBe(true);
			await expect(opener).toHaveAttribute("aria-pressed", "true");
			// It is a sheet over the main region: from the left, from the right or from the foot.
			await settle(page);
			const b = await box(page, name);
			if (name === "sidebar") expect(b?.x).toBe(0);
			if (name === "inspector") expect((b?.x ?? 0) + (b?.width ?? 0)).toBe(780);
			if (name === "dock") expect((b?.y ?? 0) + (b?.height ?? 0)).toBe(700);
			expect(await widthOf(page, "canvas")).toBe(780);
			await page.keyboard.press("Escape");
			await expect(sheet(page, label)).toBeHidden();
			await expect(opener).toBeFocused();
			await expect(opener).toHaveAttribute("aria-pressed", "false");
			// A press with the mouse takes nobody from where they are: there the focus goes back.
			await tool.focus();
			// The sheet's own close button does the same; the sidebar's has none, and the toggle that stays over it does.
			await opener.click();
			await expect(sheet(page, label)).toBeVisible();
			const close = sheet(page, label).getByRole("button", {
				name: /^Close (sidebar|inspector|lower panel)$/,
			});
			await expect(close).toHaveCount(name === "sidebar" ? 0 : 1);
			await (name === "sidebar" ? opener : close).click();
			await expect(sheet(page, label)).toBeHidden();
			await expect(tool).toBeFocused();
		});
	}

	test("opening a resource from a sheet while Agent is shown switches to Canvas", async ({
		page,
	}) => {
		await openShell(page, sizes);
		await agentPart(page).click();
		await toggle(page, "sidebar").click();
		await expect(sheet(page, "Project")).toBeVisible();
		await sheet(page, "Project")
			.getByRole("button", { name: "Resource 4, 28 nt" })
			.click();
		await expect(sheet(page, "Project")).toBeHidden();
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-main",
			"canvas",
		);
		// A sheet of the lower panel or the inspector shows over Canvas: it asks for it.
		await agentPart(page).click();
		await toggle(page, "dock").click();
		await expect(page.locator("[data-shell]")).toHaveAttribute(
			"data-main",
			"canvas",
		);
		await expect(sheet(page, "Lower panel")).toBeVisible();
	});

	test("Escape closes the topmost: a menu first, then the sheet under it", async ({
		page,
	}) => {
		await openShell(page, { width: 640, height: 700 });
		await toggle(page, "dock").click();
		await expect(sheet(page, "Lower panel")).toBeVisible();
		await page.getByRole("tab", { name: "Jobs" }).click();
		await page.getByRole("button", { name: "Lower panel menu" }).click();
		const menu = page.getByRole("menu", { name: "Lower panel menu" });
		await expect(menu).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(menu).toBeHidden();
		await expect(sheet(page, "Lower panel")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(sheet(page, "Lower panel")).toBeHidden();
	});

	test("the sidebar's sheet is no wider than the window", async ({ page }) => {
		await openShell(page, { width: 400, height: 700 });
		await toggle(page, "sidebar").click();
		await expect(sheet(page, "Project")).toBeVisible();
		await settle(page);
		expect(await box(page, "sidebar")).toMatchObject({ x: 0, width: 288 });
		expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
		await resizeTo(page, 260, 700);
		await settle(page);
		expect(await widthOf(page, "sidebar")).toBe(260);
	});

	test("a window of 320 px: nothing scrolls, and the title row keeps the sidebar's toggle and the switch", async ({
		page,
	}) => {
		await openShell(page, { width: 320, height: 512, limits: "none" });
		expect(await windowScrolls(page)).toEqual({ x: 0, y: 0 });
		const ends = await titleRow(page).evaluate((row) =>
			[...row.querySelectorAll("button, [data-slot=no-limits]")].map((el) => {
				const b = el.getBoundingClientRect();
				return [el.getAttribute("aria-label") ?? el.textContent, b.x, b.right];
			}),
		);
		expect(ends.map(([name]) => name)).toEqual([
			"Sidebar",
			"Canvas",
			"Agent, a request is waiting",
			"No limits",
		]);
		// One after the other, and all of them in the window.
		for (const [i, [name, x, right]] of ends.entries()) {
			expect(x, `${name}`).toBeGreaterThanOrEqual(
				i === 0 ? 0 : Number(ends[i - 1][2]),
			);
			expect(right, `${name}`).toBeLessThanOrEqual(320);
		}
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

test.describe("the inspector beside the viewer's body", () => {
	test("it has a close button, and Escape in it closes nothing", async ({
		page,
	}) => {
		await openShell(page, { width: 1280, height: 800 });
		const inspector = region(page, "inspector");
		await toggle(page, "inspector").click();
		await expect(inspector).toBeVisible();
		await inspector
			.getByRole("button", { name: "Stand-in inspector control" })
			.focus();
		await page.keyboard.press("Escape");
		await expect(inspector).toBeVisible();
		await inspector.getByRole("button", { name: "Close inspector" }).click();
		await expect(inspector).toBeHidden();
		await expect(toggle(page, "inspector")).toHaveAttribute(
			"aria-pressed",
			"false",
		);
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
		await choose(page, "Project beta");
		await expect(
			page.getByRole("button", { name: "Project Stand-in beta" }),
		).toBeVisible();
		// The other project has the defaults.
		expect(await box(page, "dock")).toBeNull();
		await divider(page, "sidebar").focus();
		await page.keyboard.press("End");
		await choose(page, "Project alpha");
		expect(await box(page, "dock")).not.toBeNull();
		expect(await widthOf(page, "sidebar")).toBe(264);
		expect(await storedLayout(page, "alpha")).toMatchObject({
			dockOpen: true,
			sidebarWidth: 264,
		});
		expect(await storedLayout(page, "beta")).toMatchObject({
			dockOpen: false,
			sidebarWidth: 400,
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
		expect(await widthOf(page, "sidebar")).toBe(264);
		expect(await widthOf(page, "canvas")).toBe(696);
		await openShell(page, {
			width: 1360,
			height: 860,
			stored: {
				[layoutKey("alpha")]: { version: 0, sidebarWidth: 300, dockOpen: true },
			},
		});
		expect(await widthOf(page, "sidebar")).toBe(264);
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
		expect(dock?.height).toBeLessThanOrEqual(860 * 0.6);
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
		await choose(page, "Project beta");
		await page.keyboard.press(`${MOD}+I`);
		await choose(page, "Project alpha");
		expect(await box(page, "dock")).not.toBeNull();
		await page
			.getByRole("button", { name: "Reset layout", exact: true })
			.click();
		expect(await box(page, "dock")).toBeNull();
		expect(await widthOf(page, "sidebar")).toBe(264);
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
		expect((await storedLayout(page))?.sidebarWidth).toBe(324);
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
