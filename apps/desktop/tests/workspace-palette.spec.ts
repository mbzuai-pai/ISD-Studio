import { expect, type Page, test } from "@playwright/test";
import {
	DEV,
	MOD,
	noticesErrors,
	openShell,
	region,
	settle,
	toggle,
} from "./shell-page";

noticesErrors();

// The palette (docs/design/design-system.md, section 4; docs/design/workspace-interaction.md, section 11): the frame's own
// commands and what the host gives it, in one field over the workspace.

const field = (page: Page) =>
	page.getByRole("combobox", {
		name: "Search data, files, sessions and commands",
	});
const entry = (page: Page, name: string | RegExp) =>
	page.getByRole("option", { name });
const tool = (page: Page) =>
	page.getByRole("button", { name: "Stand-in tool" });
const trace = (page: Page, what: "opened" | "standInAction") =>
	page.evaluate((key) => document.body.dataset[key], what);

/** From the stand-in tool in the viewer's bar, by its key. */
async function openPalette(page: Page) {
	await tool(page).focus();
	await page.keyboard.press(`${MOD}+K`);
	await expect(field(page)).toBeFocused();
}

test.use({ baseURL: DEV });

test("it is a dialog with a name, its field has a name, and the list filters as the person types", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await openPalette(page);
	await expect(
		page.getByRole("dialog", { name: "Search and commands" }),
	).toBeVisible();
	await page.keyboard.type("terminal");
	await expect(page.getByRole("option")).toHaveCount(1);
	await expect(entry(page, /^Show Terminal, Jobs, History/)).toBeVisible();
	await field(page).fill("nothing has this name");
	await expect(page.getByText("Nothing matches.")).toBeVisible();
	await expect(page.getByRole("option")).toHaveCount(0);
});

test("every part of the frame that a key shows has a command here, with that key beside it", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await openPalette(page);
	await expect(entry(page, /^Hide sidebar/i)).toContainText(/B$/);
	await expect(entry(page, /^Show inspector/i)).toContainText(/I$/);
	await expect(entry(page, /^Hide agent panel/i)).toContainText(/A$/);
	await expect(entry(page, /^Reset layout/i)).toBeVisible();
	await expect(entry(page, /^Settings/i)).toContainText(/,$/);
});

test("what shows and hides a region is found as other programs call it", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await openPalette(page);
	await field(page).fill("toggle");
	await expect(page.getByRole("option")).toHaveText([
		/Sidebar/,
		/Terminal/,
		/Inspector/,
		/Agent panel/,
	]);
	for (const [words, name] of [
		["toggle sidebar", /^Hide Sidebar/],
		["dock", /^Show Terminal, Jobs, History/],
	] as const) {
		await field(page).fill(words);
		await expect(page.getByRole("option")).toHaveCount(1);
		await expect(entry(page, name)).toBeVisible();
	}
	// Nobody sees or hears the words.
	await expect(page.getByRole("option")).not.toContainText(/toggle|dock/i);
});

test("a command runs after focus is back, so that the region it opens has it", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await openPalette(page);
	await page.keyboard.type("show inspector");
	await page.keyboard.press("Enter");
	await expect(field(page)).toHaveCount(0);
	await expect(region(page, "inspector")).toBeVisible();
	await expect(toggle(page, "inspector")).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	// Now it offers to hide it, and what hides from the canvas leaves focus in the canvas.
	await openPalette(page);
	await entry(page, /^Hide inspector/i).click();
	await expect(region(page, "inspector")).toBeHidden();
	await expect(tool(page)).toBeFocused();
	// The two regions that are opened to type in have the person in them, as with their keys.
	for (const [words, name] of [
		["show terminal", "dock"],
		["hide agent panel", null],
		["show agent panel", "agent"],
	] as const) {
		await openPalette(page);
		await page.keyboard.type(words);
		await page.keyboard.press("Enter");
		await expect(field(page)).toHaveCount(0);
		if (name)
			await expect
				.poll(() =>
					region(page, name).evaluate((el) =>
						el.contains(document.activeElement),
					),
				)
				.toBe(true);
		// It runs a moment after the palette has gone, and the palette offers the other way round only then.
		else await expect(region(page, "agent")).toBeHidden();
	}
});

test("a resource opens from it, and the arrows choose", async ({ page }) => {
	await openShell(page, { width: 1360, height: 860 });
	await openPalette(page);
	await page.keyboard.type("Resource 1");
	await page.keyboard.press("ArrowDown");
	await expect(page.getByRole("option", { selected: true })).toHaveCount(1);
	const chosen = await page
		.getByRole("option", { selected: true })
		.locator("span")
		.first()
		.textContent();
	await page.keyboard.press("Enter");
	await expect(field(page)).toHaveCount(0);
	expect(chosen).toMatch(/^Resource 1\d$/);
	await expect(
		region(page, "canvas").getByRole("tab", { selected: true }),
	).toContainText(String(chosen));
});

test("its own key closes it again, the keys of the frame wait while it is open, and nothing typed goes elsewhere", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await openPalette(page);
	for (const keys of [`${MOD}+B`, `${MOD}+Shift+A`, `${MOD}+J`, "F6"])
		await page.keyboard.press(keys);
	await expect(region(page, "sidebar")).toBeVisible();
	await expect(region(page, "agent")).toBeVisible();
	await expect(region(page, "dock")).toBeHidden();
	await expect(field(page)).toBeFocused();
	await page.keyboard.press(`${MOD}+K`);
	await expect(field(page)).toHaveCount(0);
	await expect(tool(page)).toBeFocused();
});

test("over a sheet it closes the sheet, and focus goes back to where the sheet was opened from", async ({
	page,
}) => {
	await openShell(page, { width: 1000, height: 760 });
	await tool(page).focus();
	await page.keyboard.press(`${MOD}+B`);
	await expect(region(page, "sidebar")).toBeVisible();
	await page.keyboard.press(`${MOD}+K`);
	await expect(field(page)).toBeFocused();
	await expect(region(page, "sidebar")).toBeHidden();
	await expect(page.getByRole("dialog")).toHaveCount(1);
	await page.keyboard.press("Escape");
	await expect(tool(page)).toBeFocused();
});

test("Escape on a command, then Enter, and the command does not run", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	for (const pause of [0, 40, 80, 120]) {
		await openPalette(page);
		await page.keyboard.type("hide sidebar");
		await expect(entry(page, /^Hide sidebar/i)).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await page.keyboard.press("Escape");
		await page.waitForTimeout(pause);
		await page.keyboard.press("Enter");
		await page.waitForTimeout(300);
		await expect(region(page, "sidebar"), `${pause} ms`).toBeVisible();
	}
});

test("closed, opened and closed again within a moment, it gives the place back all the same", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	await openPalette(page);
	// The frame looks for lost focus 60 ms after it was lost. The page is busy until the look for the first closing is due, and the
	// second Escape is the task before it: the look then comes between that closing and the palette, which hands focus back.
	const at = await page.evaluate(async () => {
		const mac = /Mac/.test(navigator.platform);
		const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
		const press = (init: KeyboardEventInit) =>
			(document.activeElement ?? document.body).dispatchEvent(
				new KeyboardEvent("keydown", {
					bubbles: true,
					cancelable: true,
					...init,
				}),
			);
		const typing = () =>
			document.activeElement?.getAttribute("role") === "combobox";
		press({ key: "Escape", code: "Escape" });
		while (typing()) await wait(0);
		const lost = performance.now();
		await wait(20);
		const before = document.activeElement;
		press({ key: "k", code: "KeyK", metaKey: mac, ctrlKey: !mac });
		for (let i = 0; i < 50 && !typing(); i++) await Promise.resolve();
		const opened = typing();
		const { port1, port2 } = new MessageChannel();
		const closed = new Promise<void>((done) => {
			port1.onmessage = () => {
				press({ key: "Escape", code: "Escape" });
				done();
			};
		});
		port2.postMessage(null);
		while (performance.now() < lost + 100);
		await closed;
		await wait(200);
		return { opened, back: document.activeElement === before };
	});
	expect(at).toEqual({ opened: true, back: true });
});

test("a press beside it closes it and reaches nothing under it", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	const row = await region(page, "sidebar")
		.getByRole("button", { name: "Resource 9, 33 nt" })
		.boundingBox();
	if (!row) throw new Error("the row is not drawn");
	await openPalette(page);
	await settle(page);
	await page.mouse.click(row.x + 40, row.y + 10);
	await expect(field(page)).toHaveCount(0);
	expect(await trace(page, "opened")).toBeUndefined();
	await expect(tool(page)).toBeFocused();
});

for (const [width, height] of [
	[720, 450],
	[560, 640],
	[320, 640],
])
	test(`at ${width} × ${height} it stays inside the window and its list scrolls in it`, async ({
		page,
	}) => {
		await openShell(page, { width, height });
		await openPalette(page);
		await settle(page);
		const b = await page.getByRole("dialog").boundingBox();
		if (!b) throw new Error("the palette is not drawn");
		expect(b.x).toBeGreaterThanOrEqual(8);
		expect(b.x + b.width).toBeLessThanOrEqual(width - 8);
		expect(b.y + b.height).toBeLessThanOrEqual(height);
		await page.keyboard.press("End");
		await expect(page.getByRole("option").last()).toBeInViewport();
	});

test("with forced colours the entry that is chosen has an outline, and no glyph is lost", async ({
	page,
}) => {
	await page.emulateMedia({ forcedColors: "active" });
	await openShell(page, { width: 1360, height: 860 });
	await openPalette(page);
	const chosen = page.getByRole("option", { selected: true });
	await expect(chosen).toHaveCSS("outline-style", "solid");
	const [glyph, words] = await chosen.evaluate((el) => [
		getComputedStyle(el.querySelector("svg") as Element).color,
		getComputedStyle(el).color,
	]);
	expect(glyph).toBe(words);
});
