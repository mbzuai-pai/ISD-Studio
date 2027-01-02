// What lies over the frame and has focus: a dialog that asks, and an open menu (docs/design/design-system.md, section 8). The
// dialog keeps focus and the frame's keys until it is answered, also over a sheet, which holds focus itself. A menu gives focus
// to its button when it has closed, and the frame does not pull against it: what the person asked for has focus after that.
import { expect, type Page, test } from "@playwright/test";
import {
	DEV,
	layoutKey,
	MOD,
	messageField,
	noticesErrors,
	openShell,
	region,
	resizeTo,
	settle,
	storedLayout,
	toggle,
} from "./shell-page";

noticesErrors();

test.use({ baseURL: DEV });

const composer = messageField;
const terminal = (page: Page) => page.getByLabel("Stand-in terminal");
const palette = (page: Page) =>
	page.getByLabel("Search data, files, sessions and commands");
const tool = (page: Page) =>
	page.getByRole("button", { name: "Stand-in tool" });
const safe = (page: Page) => page.getByRole("button", { name: "Keep it" });
const question = (page: Page, name: "sidebar" | "dock" | "inspector") =>
	region(page, name).getByRole("button", { name: "Stand-in question" });
/** The region's menu; the sidebar's slide-over has none of its own, and there it is a section's. */
const menuOf = (page: Page, name: "sidebar" | "dock" | "inspector" | "agent") =>
	region(page, name)
		.getByRole("button", { name: / menu$/ })
		.first();

const stored = (layout: object) => ({
	[layoutKey("alpha")]: { version: 1, ...layout },
});

/** What the page threw while a test ran. */
const errorsOf = (page: Page) => {
	const errors: string[] = [];
	page.on("pageerror", (error) => errors.push(error.message));
	return errors;
};

/** Longer than the frame waits before it looks for focus that was lost. */
const afterTheLook = (page: Page) => page.waitForTimeout(200);

/** The control that has focus draws the ring. */
const hasRing = (page: Page) =>
	page.evaluate(() => {
		const s = getComputedStyle(document.activeElement as HTMLElement);
		return s.outlineStyle === "solid" && Number.parseFloat(s.outlineWidth) >= 2;
	});

test.describe("a dialog opened from a sheet has the keyboard", () => {
	for (const [name, width, key] of [
		["sidebar", 960, "B"],
		["dock", 735, "J"],
		["inspector", 735, "I"],
	] as const)
		for (const how of ["the mouse", "a key"] as const)
			test(`from the ${name}'s sheet, by ${how}`, async ({ page }) => {
				const errors = errorsOf(page);
				await openShell(page, {
					width,
					height: 860,
					stored: stored({ dockView: "terminal" }),
				});
				if (how === "the mouse") await toggle(page, name).click();
				else await page.keyboard.press(`${MOD}+${key}`);
				await settle(page);
				await expect(region(page, name)).toHaveAttribute("role", "dialog");
				if (how === "the mouse") await question(page, name).click();
				else {
					await question(page, name).focus();
					await page.keyboard.press("Enter");
				}
				await expect(page.getByRole("alertdialog")).toBeVisible();
				await afterTheLook(page);
				await expect(safe(page)).toBeFocused();
				expect(await hasRing(page)).toBe(true);
				// The frame's keys wait: Settings does not open behind the question.
				await page.keyboard.press(`${MOD}+,`);
				await expect(page.locator("body")).not.toHaveAttribute(
					"data-stand-in-action",
				);
				await expect(safe(page)).toBeFocused();
				// Tab goes round in the dialog and not in the sheet behind it.
				for (const button of ["Go on", "Keep it", "Go on"]) {
					await page.keyboard.press("Tab");
					await expect(
						page.getByRole("button", { name: button }),
					).toBeFocused();
				}
				// Escape closes the dialog and not the sheet, and the button that asked has focus again.
				await page.keyboard.press("Escape");
				await expect(page.getByRole("alertdialog")).toHaveCount(0);
				await expect(question(page, name)).toBeFocused();
				await expect(region(page, name)).toBeVisible();
				// Enter is the safe choice.
				await page.keyboard.press("Enter");
				await expect(safe(page)).toBeFocused();
				await page.keyboard.press("Enter");
				await expect(page.getByRole("alertdialog")).toHaveCount(0);
				await expect(question(page, name)).toBeFocused();
				await expect(region(page, name)).toBeVisible();
				expect(errors).toEqual([]);
			});
});

test.describe("the frame's keys and a dialog", () => {
	test("while a dialog asks, none of them acts: the layout stays, and the safe choice keeps focus and ring", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await question(page, "sidebar").click();
		await expect(safe(page)).toBeFocused();
		for (const key of [
			`${MOD}+B`,
			`${MOD}+J`,
			`${MOD}+I`,
			`${MOD}+Shift+A`,
			`${MOD}+L`,
			`${MOD}+Shift+E`,
			`${MOD}+K`,
			`${MOD}+,`,
			"F6",
			"Shift+F6",
		]) {
			await page.keyboard.press(key);
			await expect(safe(page), key).toBeFocused();
			expect(await hasRing(page), key).toBe(true);
		}
		await afterTheLook(page);
		expect(await storedLayout(page)).toBeNull();
		await expect(safe(page)).toBeFocused();
		// They act again as soon as it is answered, also while the scrim fades.
		await page.keyboard.press("Escape");
		await page.keyboard.press(`${MOD}+J`);
		await expect(region(page, "dock")).toBeVisible();
	});

	for (const [what, open] of [
		[
			"a dialog",
			async (page: Page) => {
				await question(page, "sidebar").click();
				await expect(safe(page)).toBeFocused();
			},
		],
		[
			"the palette",
			async (page: Page) => {
				await page.keyboard.press(`${MOD}+K`);
				await expect(palette(page)).toBeFocused();
			},
		],
	] as const)
		for (const [key, field] of [
			["L", composer],
			["J", terminal],
		] as const)
			test(`${what} that has just closed takes nobody back from where Mod+${key} leads`, async ({
				page,
			}) => {
				const errors = errorsOf(page);
				await openShell(page, {
					width: 1360,
					height: 860,
					stored: stored({ dockView: "terminal" }),
				});
				await tool(page).focus();
				await open(page);
				await page.keyboard.press("Escape");
				await page.keyboard.press(`${MOD}+${key}`);
				await expect(field(page)).toBeFocused();
				await page.keyboard.type("hello there", { delay: 30 });
				await afterTheLook(page);
				await expect(field(page)).toBeFocused();
				await expect(field(page)).toHaveValue("hello there");
				expect(errors).toEqual([]);
			});

	test("a popover that is not modal lets them through", async ({ page }) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.evaluate(() => {
			const popover = document.createElement("div");
			popover.setAttribute("role", "dialog");
			popover.append(document.createElement("button"));
			document.body.append(popover);
			popover.querySelector("button")?.focus();
		});
		await page.keyboard.press(`${MOD}+J`);
		await expect(region(page, "dock")).toBeVisible();
	});
});

test.describe("a key that leads to a place to type closes the sheet that would hold focus back", () => {
	for (const [width, key, field, closed] of [
		[960, "J", terminal, {}],
		[960, "Shift+A", composer, { agentOpen: false }],
		[735, "Shift+A", composer, {}],
		[735, "J", terminal, {}],
		[960, "L", composer, {}],
	] as const)
		test(`at ${width}, Mod+${key} from the search in the sidebar's sheet`, async ({
			page,
		}) => {
			const errors = errorsOf(page);
			await openShell(page, {
				width,
				height: 860,
				stored: stored({ dockView: "terminal", ...closed }),
			});
			await page.keyboard.press(`${MOD}+B`);
			await settle(page);
			await region(page, "sidebar")
				.getByRole("button", { name: "Agent 1 · Stand-in session, needs you" })
				.focus();
			await page.keyboard.press(`${MOD}+${key}`);
			await expect(field(page)).toBeFocused();
			await page.keyboard.type("hello there");
			await afterTheLook(page);
			await expect(field(page)).toBeFocused();
			await expect(field(page)).toHaveValue("hello there");
			await expect(region(page, "sidebar")).toBeHidden();
			expect(errors).toEqual([]);
		});

	test("a key that only hides a region leaves the sheet and the person in it", async ({
		page,
	}) => {
		await openShell(page, {
			width: 960,
			height: 860,
			stored: stored({ dockOpen: true }),
		});
		await page.keyboard.press(`${MOD}+B`);
		await settle(page);
		const row = region(page, "sidebar").getByRole("button", {
			name: "Agent 1 · Stand-in session, needs you",
		});
		await row.focus();
		await page.keyboard.press(`${MOD}+J`);
		await expect(region(page, "dock")).toBeHidden();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(region(page, "agent")).toBeHidden();
		await afterTheLook(page);
		await expect(region(page, "sidebar")).toBeVisible();
		await expect(row).toBeFocused();
	});
});

test.describe("a key that goes somewhere while a menu is open closes the menu and goes there", () => {
	for (const how of ["the mouse", "a key"] as const) {
		const openMenu = async (
			page: Page,
			name: "sidebar" | "dock" | "inspector" | "agent",
		) => {
			if (how === "the mouse") await menuOf(page, name).click();
			else {
				await menuOf(page, name).focus();
				await page.keyboard.press("Enter");
			}
			await expect(page.getByRole("menu")).toBeVisible();
		};

		test(`Mod+I with the menu of the sidebar's sheet open, by ${how}: the inspector's first control`, async ({
			page,
		}) => {
			const errors = errorsOf(page);
			await openShell(page, { width: 720, height: 860 });
			await page.keyboard.press(`${MOD}+B`);
			await settle(page);
			await openMenu(page, "sidebar");
			await page.keyboard.press(`${MOD}+I`);
			await expect(page.getByRole("menu")).toHaveCount(0);
			await expect(region(page, "sidebar")).toBeHidden();
			await expect(
				page.getByRole("button", { name: "Stand-in inspector control" }),
			).toBeFocused();
			expect(errors).toEqual([]);
		});

		for (const width of [1280, 960])
			test(`at ${width}, Mod+L with the sidebar's menu open, by ${how}: the message field`, async ({
				page,
			}) => {
				const errors = errorsOf(page);
				await openShell(page, { width, height: 860 });
				await tool(page).focus();
				if (width < 1180) await page.keyboard.press(`${MOD}+B`);
				await settle(page);
				await openMenu(page, "sidebar");
				await page.keyboard.press(`${MOD}+L`);
				// The menu goes at once: every letter of a fast typist arrives, the first one too.
				await page.waitForTimeout(25);
				await page.keyboard.type("here");
				await expect(page.getByRole("menu")).toHaveCount(0);
				await expect(composer(page)).toBeFocused();
				await expect(composer(page)).toHaveValue("here");
				expect(errors).toEqual([]);
			});

		for (const [name, key] of [
			["sidebar", "B"],
			["dock", "J"],
			["inspector", "I"],
			["agent", "Shift+A"],
		] as const)
			test(`${name}: its key hides it with its menu open, by ${how}, and shows it again with the person at the menu's button`, async ({
				page,
			}) => {
				const errors = errorsOf(page);
				await openShell(page, {
					width: 1360,
					height: 860,
					stored: stored({ dockOpen: true, inspectorOpen: true }),
				});
				await tool(page).focus();
				await openMenu(page, name);
				await page.keyboard.press(`${MOD}+${key}`);
				await expect(region(page, name)).toBeHidden();
				await expect(page.getByRole("menu")).toHaveCount(0);
				await expect(tool(page)).toBeFocused();
				await page.keyboard.press(`${MOD}+${key}`);
				await expect(region(page, name)).toBeVisible();
				await expect(menuOf(page, name)).toBeFocused();
				expect(errors).toEqual([]);
			});
	}

	for (const how of ["the mouse", "a key"] as const)
		for (const width of [1360, 960])
			test(`at ${width}, Mod+K with the sidebar's menu open, by ${how}: the palette has the cursor, and Escape leads back`, async ({
				page,
			}) => {
				const errors = errorsOf(page);
				await openShell(page, { width, height: 860 });
				await tool(page).focus();
				if (width < 1180) await page.keyboard.press(`${MOD}+B`);
				await settle(page);
				if (how === "the mouse") await menuOf(page, "sidebar").click();
				else {
					await menuOf(page, "sidebar").focus();
					await page.keyboard.press("Enter");
				}
				await expect(page.getByRole("menu")).toBeVisible();
				await page.keyboard.press(`${MOD}+K`);
				await expect(page.getByRole("menu")).toHaveCount(0);
				await expect(palette(page)).toBeFocused();
				await page.keyboard.type("res");
				await expect(palette(page)).toHaveValue("res");
				await page.keyboard.press("Escape");
				await expect(palette(page)).toHaveCount(0);
				// A sheet goes when the palette comes, and the person goes back to where they were before it.
				await expect(
					width < 1180 ? tool(page) : menuOf(page, "sidebar"),
				).toBeFocused();
				expect(errors).toEqual([]);
			});

	test("F6 from an open menu goes on from the region whose menu it is", async ({
		page,
	}) => {
		const errors = errorsOf(page);
		await openShell(page, { width: 1360, height: 860 });
		await menuOf(page, "sidebar").click();
		await expect(page.getByRole("menu")).toBeVisible();
		await page.keyboard.press("F6");
		await expect(page.getByRole("menu")).toHaveCount(0);
		await expect(tool(page)).toBeFocused();
		expect(errors).toEqual([]);
	});

	test("a change of width that hides the region with its menu open sends the person back to where they were", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await tool(page).focus();
		await menuOf(page, "sidebar").click();
		await expect(page.getByRole("menu")).toBeVisible();
		await resizeTo(page, 1000, 860);
		await expect(region(page, "sidebar")).toBeHidden();
		await expect(tool(page)).toBeFocused();
	});
});
