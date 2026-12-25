// Where the person types stays theirs (docs/design/design-system.md, section 8): hiding and showing a region, narrowing and
// growing the window, a press on a toggle, and the keys that go somewhere. Most of these type, do the thing, and type on: the
// whole text has to be there.
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	actAs,
	DEV,
	layoutKey,
	MOD,
	openShell,
	region,
	resizeTo,
	settle,
	storedLayout,
	toggle,
} from "./shell-page";

test.use({ baseURL: DEV });

const WIDE = { width: 1360, height: 860 };
const composer = (page: Page) => page.getByLabel("Stand-in composer");
const terminal = (page: Page) => page.getByLabel("Stand-in terminal");
const search = (page: Page) => page.getByLabel("Search the project");
const tool = (page: Page) =>
	page.getByRole("button", { name: "Stand-in tool" });
const resource = (page: Page, n: number) =>
	page.getByRole("button", { name: `Resource ${n}`, exact: true });
const railView = (page: Page, id: string) =>
	page.locator(`[data-rail-view="${id}"]`);
const half = (page: Page, name: RegExp) =>
	page
		.getByRole("group", { name: "Canvas or agent" })
		.getByRole("button", { name });

/** The region that has focus itself, or the region of the control that has it. */
const focusOn = (page: Page) =>
	page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		return el === document.body
			? "the page"
			: (el?.dataset.region ??
					`in ${el?.closest<HTMLElement>("[data-region]")?.dataset.region}`);
	});

/** A field in the inspector, which the stand-in has none of. */
async function addField(page: Page) {
	await region(page, "inspector").evaluate((el) => {
		const field = document.createElement("input");
		field.setAttribute("aria-label", "Name");
		el.querySelector("[data-region-body]")?.prepend(field);
	});
	return page.getByLabel("Name", { exact: true });
}

/** The four regions, each with a place to type and its key. */
const FIELDS: Record<
	"sidebar" | "dock" | "inspector" | "agent",
	{ key: string; field: (page: Page) => Promise<Locator> }
> = {
	sidebar: { key: "B", field: async (page) => search(page) },
	dock: { key: "J", field: async (page) => terminal(page) },
	inspector: { key: "I", field: addField },
	agent: { key: "Shift+A", field: async (page) => composer(page) },
};

const allOpen = {
	[layoutKey("alpha")]: {
		version: 1,
		dockOpen: true,
		inspectorOpen: true,
		sidebarView: "search",
		dockView: "output",
	},
};

test.describe("hiding a region and showing it again", () => {
	for (const name of ["sidebar", "dock", "inspector", "agent"] as const)
		for (const how of ["its key", "its toggle"] as const)
			test(`${name}, by ${how}: the person types on where they were, in the middle of a word`, async ({
				page,
			}) => {
				// The dock's place to type is a terminal, where only Command is Studio's.
				const mod = name === "dock" ? await actAs(page, "mac") : MOD;
				await openShell(page, { ...WIDE, stored: allOpen });
				const { key, field } = FIELDS[name];
				const at = await field(page);
				const press = () =>
					how === "its key"
						? page.keyboard.press(`${mod}+${key}`)
						: toggle(page, name).click();
				await tool(page).focus();
				await at.focus();
				await page.keyboard.type("helo");
				await page.keyboard.press("ArrowLeft");
				await press();
				await expect(region(page, name)).toBeHidden();
				// Back to where they were before they came, and not to the toggle.
				await expect(tool(page)).toBeFocused();
				await press();
				await expect(region(page, name)).toBeVisible();
				await expect(at).toBeFocused();
				await page.keyboard.type("l");
				await page.keyboard.press("ArrowRight");
				await page.keyboard.type(" you");
				await expect(at).toHaveValue("hello you");
				await expect(region(page, name)).toBeVisible();
			});

	test("with nowhere to go back to, focus is on the canvas itself, where the space bar presses nothing", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await composer(page).focus();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(region(page, "agent")).toBeHidden();
		await expect.poll(() => focusOn(page)).toBe("canvas");
		await page.keyboard.press("Space");
		await page.keyboard.press("Enter");
		await expect(region(page, "agent")).toBeHidden();
	});

	test("focus is back at once: a letter typed right after the key is not lost", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await page.keyboard.press(`${MOD}+Shift+F`);
		await composer(page).focus();
		// Two frames later, and not when the frame looks for focus that was lost.
		const at = await toggle(page, "agent").evaluate(async (el) => {
			(el as HTMLElement).click();
			for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
			return document.activeElement?.getAttribute("aria-label");
		});
		expect(at).toBe("Search the project");
	});

	test("closed with its close button by someone who types elsewhere, the inspector does not take them in when it is shown again", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, stored: allOpen });
		await composer(page).focus();
		await page.getByRole("button", { name: "Close inspector" }).click();
		await expect(composer(page)).toBeFocused();
		await page.keyboard.press(`${MOD}+I`);
		await expect(region(page, "inspector")).toBeVisible();
		await page.keyboard.type("on");
		await expect(composer(page)).toHaveValue("on");
	});

	test("a window that comes back to the front changes nothing about it", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await tool(page).focus();
		await composer(page).focus();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(tool(page)).toBeFocused();
		// What the browser says again when the window gets focus.
		await tool(page).evaluate((el) =>
			el.dispatchEvent(new FocusEvent("focusin", { bubbles: true })),
		);
		await toggle(page, "agent").click();
		await expect(composer(page)).toBeFocused();
	});

	test("a toggle the person came by is not where they go back to", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await tool(page).focus();
		await toggle(page, "agent").focus();
		await composer(page).focus();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(tool(page)).toBeFocused();
	});

	test("whoever has used something else in between stays there", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		for (const what of ["typed", "pressed", "gone elsewhere"]) {
			await page.keyboard.press(`${MOD}+Shift+F`);
			await search(page).fill("");
			await composer(page).focus();
			await toggle(page, "agent").click();
			await expect(search(page)).toBeFocused();
			if (what === "typed") await page.keyboard.type("x");
			else if (what === "pressed")
				await page.getByText("Match 3", { exact: true }).click();
			else await resourceless(page);
			const at = await focusOn(page);
			await toggle(page, "agent").click();
			await expect(region(page, "agent")).toBeVisible();
			await page.waitForTimeout(100);
			expect(await focusOn(page), what).toBe(at);
		}
	});

	test("a region that is hidden with its close button does not come back on that button", async ({
		page,
	}) => {
		await openShell(page, { ...WIDE, stored: allOpen });
		await tool(page).focus();
		const field = await addField(page);
		await field.focus();
		await page.getByRole("button", { name: "Close inspector" }).focus();
		await page.keyboard.press("Enter");
		await expect(region(page, "inspector")).toBeHidden();
		await expect(tool(page)).toBeFocused();
		await page.keyboard.press(`${MOD}+I`);
		await expect(field).toBeFocused();
		// The space bar types, and closes nothing.
		await page.keyboard.press("Space");
		await expect(region(page, "inspector")).toBeVisible();
	});

	test("the sidebar's sheet, closed with its close button, comes back to the row used last", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 1080 });
		await page.keyboard.press(`${MOD}+B`);
		await settle(page);
		await resource(page, 2).focus();
		await page.getByRole("button", { name: "Close sidebar" }).focus();
		await page.keyboard.press("Enter");
		await expect(region(page, "sidebar")).toBeHidden();
		await page.keyboard.press(`${MOD}+B`);
		await expect(resource(page, 2)).toBeFocused();
	});

	test("at 735, from one sheet to the other and back, the last one that closes leads back to the control the person came from", async ({
		page,
	}) => {
		const mod = await actAs(page, "mac");
		await openShell(page, {
			width: 735,
			height: 860,
			stored: {
				[layoutKey("alpha")]: { version: 1, dockView: "output" },
			},
		});
		await tool(page).focus();
		await page.keyboard.press(`${mod}+J`);
		await expect(terminal(page)).toBeFocused();
		await page.keyboard.press(`${mod}+B`);
		await expect(region(page, "sidebar")).toBeVisible();
		await expect(region(page, "dock")).toBeHidden();
		await page.keyboard.press(`${mod}+J`);
		await expect(terminal(page)).toBeFocused();
		await page.keyboard.press(`${mod}+J`);
		await expect(region(page, "dock")).toBeHidden();
		await expect(tool(page)).toBeFocused();
	});

	test("the way back is to where the person came from, and not to a place they left before that", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await resource(page, 2).focus();
		await tool(page).focus();
		await resource(page, 3).focus();
		await page.keyboard.press(`${MOD}+J`);
		await expect.poll(() => focusOn(page)).toBe("in dock");
		await page.keyboard.press(`${MOD}+J`);
		await expect(resource(page, 3)).toBeFocused();
	});

	test("whoever came from the page, where they had clicked on nothing, goes back to no control", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await tool(page).focus();
		await region(page, "sidebar").getByText("Stand-in: Explorer").click();
		await expect.poll(() => focusOn(page)).toBe("the page");
		await page.keyboard.press(`${MOD}+J`);
		await expect.poll(() => focusOn(page)).toBe("in dock");
		await page.keyboard.press(`${MOD}+J`);
		await expect.poll(() => focusOn(page)).toBe("canvas");
	});

	test("a click on nothing in a sheet does not make it the place they came from", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 1080 });
		await tool(page).focus();
		await page.keyboard.press(`${MOD}+B`);
		await settle(page);
		await region(page, "sidebar").getByText("Stand-in: Explorer").click();
		await expect.poll(() => focusOn(page)).toBe("the page");
		await page.getByRole("button", { name: "A folder" }).click();
		await page.keyboard.press("Escape");
		await expect(tool(page)).toBeFocused();
	});

	test("where the person was put on the region itself, they go back to the control they used last in it, if it still stands", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await tool(page).focus();
		// The control that has focus goes, and the frame puts the person on the region.
		await region(page, "canvas").evaluate((el) => {
			const passing = document.createElement("button");
			passing.dataset.slot = "divider";
			el.append(passing);
			passing.focus();
			passing.remove();
		});
		await expect.poll(() => focusOn(page)).toBe("canvas");
		await page.keyboard.press(`${MOD}+J`);
		await expect.poll(() => focusOn(page)).toBe("in dock");
		await page.keyboard.press(`${MOD}+J`);
		await expect(tool(page)).toBeFocused();
	});

	for (const [again, lands] of [
		["at once, the tab they were on", "tab"],
		["after something else was used, the place to type", "terminal"],
	] as const)
		test(`at 735, the dock's sheet left from a tab and opened again: ${again}`, async ({
			page,
		}) => {
			await openShell(page, {
				width: 735,
				height: 860,
				stored: {
					[layoutKey("alpha")]: { version: 1, dockView: "output" },
				},
			});
			await tool(page).focus();
			await page.keyboard.press(`${MOD}+J`);
			await expect(terminal(page)).toBeFocused();
			const tab = page.getByRole("tab", { name: "Jobs" });
			await tab.focus();
			await page.keyboard.press(`${MOD}+J`);
			await expect(tool(page)).toBeFocused();
			if (lands === "terminal")
				await page.getByRole("button", { name: "Reset layout" }).focus();
			await page.keyboard.press(`${MOD}+J`);
			await expect(lands === "tab" ? tab : terminal(page)).toBeFocused();
		});

	test("a document has its selection back", async ({ page }) => {
		await openShell(page, WIDE);
		await region(page, "agent").evaluate((el) => {
			const part = document.createElement("div");
			part.contentEditable = "true";
			part.setAttribute("aria-label", "A document");
			part.textContent = "one two three";
			el.querySelector("[data-region-body]")?.prepend(part);
		});
		const document_ = page.getByLabel("A document");
		// Going back to a field takes the page's selection there.
		await page.keyboard.press(`${MOD}+Shift+F`);
		await expect(search(page)).toBeFocused();
		await document_.evaluate((el) => {
			(el as HTMLElement).focus();
			const text = el.firstChild as Text;
			document.getSelection()?.setBaseAndExtent(text, 4, text, 7);
		});
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(region(page, "agent")).toBeHidden();
		await expect(search(page)).toBeFocused();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(document_).toBeFocused();
		await page.keyboard.type("2");
		await expect(document_).toHaveText("one 2 three");
	});
});

/** Focus moves by something that is neither a key nor a press: a screen reader's own command. */
const resourceless = (page: Page) =>
	page
		.getByRole("button", { name: "Reset layout" })
		.evaluate((el) => el.focus());

test.describe("showing a region the person was not in", () => {
	for (const [name, key] of [
		["sidebar", "B"],
		["inspector", "I"],
	] as const)
		test(`Mod+${key} shows the ${name} to look at: typing goes on`, async ({
			page,
		}) => {
			await openShell(page, {
				...WIDE,
				stored: { [layoutKey("alpha")]: { version: 1, sidebarOpen: false } },
			});
			await composer(page).focus();
			await page.keyboard.type("one ");
			await page.keyboard.press(`${MOD}+${key}`);
			await expect(region(page, name)).toBeVisible();
			await page.keyboard.type("two ");
			await page.keyboard.press(`${MOD}+${key}`);
			await expect(region(page, name)).toBeHidden();
			await page.keyboard.type("three");
			await expect(composer(page)).toHaveValue("one two three");
		});

	for (const [width, height] of [
		[1360, 860],
		[960, 1080],
		[720, 900],
	])
		test(`at ${width}, Mod+J goes into the dock's open tab and Mod+Shift+A into the message field`, async ({
			page,
		}) => {
			const mod = await actAs(page, "mac");
			await openShell(page, {
				width,
				height,
				stored: {
					[layoutKey("alpha")]: {
						version: 1,
						agentOpen: false,
						dockView: "output",
					},
				},
			});
			await tool(page).focus();
			await page.keyboard.press(`${mod}+J`);
			await expect(terminal(page)).toBeFocused();
			await page.keyboard.press(`${mod}+J`);
			await expect(tool(page)).toBeFocused();
			await page.keyboard.press(`${mod}+Shift+A`);
			await expect(composer(page)).toBeFocused();
			await page.keyboard.press(`${mod}+Shift+A`);
			await expect(tool(page)).toBeFocused();
		});

	test("by its toggle or the rail nobody is moved, and typing goes on", async ({
		page,
	}) => {
		await openShell(page, {
			...WIDE,
			stored: { [layoutKey("alpha")]: { version: 1, sidebarOpen: false } },
		});
		await composer(page).focus();
		let text = "";
		for (const press of [
			toggle(page, "sidebar"),
			toggle(page, "dock"),
			toggle(page, "inspector"),
			railView(page, "tools"),
			page.getByRole("button", { name: "Close inspector" }),
			toggle(page, "dock"),
			toggle(page, "sidebar"),
		]) {
			await press.click();
			await page.keyboard.type("a b ");
			text += "a b ";
		}
		await expect(composer(page)).toHaveValue(text);
		// The space bar pressed none of them.
		expect(await storedLayout(page)).toMatchObject({
			sidebarOpen: false,
			dockOpen: false,
			inspectorOpen: false,
		});
	});

	test("at 720, by the switch: the half that goes sends the person back, the half that comes has them again", async ({
		page,
	}) => {
		await openShell(page, { width: 720, height: 900 });
		await tool(page).focus();
		await half(page, /^Agent/).click();
		await expect(region(page, "agent")).toBeVisible();
		await expect.poll(() => focusOn(page)).toBe("agent");
		await half(page, /^Canvas/).click();
		await expect(tool(page)).toBeFocused();
		await page.keyboard.press(`${MOD}+L`);
		await page.keyboard.type("one ");
		await half(page, /^Canvas/).click();
		await half(page, /^Agent/).click();
		await page.keyboard.type("two");
		await expect(composer(page)).toHaveValue("one two");
	});

	test("Search opens with the cursor in its field, by its button and by its key, at every width", async ({
		page,
	}) => {
		for (const [width, height] of [
			[1360, 860],
			[960, 1080],
			[720, 900],
		]) {
			await openShell(page, { width, height });
			await railView(page, "search").click();
			await expect(search(page)).toBeFocused();
			await page.keyboard.type("Match 1");
			await page.keyboard.press("Tab");
			await expect(search(page)).not.toBeFocused();
			await page.keyboard.press(`${MOD}+Shift+F`);
			await expect(search(page)).toBeFocused();
			await expect(search(page)).toHaveValue("Match 1");
		}
	});
});

test.describe("a window that changes its layout keeps the region the person is in", () => {
	const type = async (page: Page, at: Locator, resize: () => Promise<void>) => {
		await at.focus();
		await page.keyboard.type("a sentnce");
		for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
		await resize();
		await page.keyboard.type("e");
		for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
		await page.keyboard.type(" and more");
		await expect(at).toHaveValue("a sentence and more");
		await expect(at).toBeFocused();
	};

	test("typing a message at 1360, then 735, then 1360", async ({ page }) => {
		await openShell(page, WIDE);
		await type(page, composer(page), () => resizeTo(page, 735, 860));
		await expect(region(page, "canvas")).toBeHidden();
		await resizeTo(page, 1360, 860);
		await page.keyboard.type("!");
		await expect(composer(page)).toHaveValue("a sentence and more!");
	});

	test("an agent panel that was closed, and is opened below 868, stays when the window grows", async ({
		page,
	}) => {
		await openShell(page, {
			width: 735,
			height: 860,
			stored: { [layoutKey("alpha")]: { version: 1, agentOpen: false } },
		});
		await page.keyboard.press(`${MOD}+L`);
		await type(page, composer(page), () => resizeTo(page, 1360, 860));
	});

	for (const [name, width] of [
		["sidebar", 1000],
		["sidebar", 735],
		["dock", 735],
		["inspector", 735],
	] as const)
		test(`typing in the ${name} at 1360, then ${width}: it is a sheet with the person in it, and Escape or its toggle leads back`, async ({
			page,
		}) => {
			await openShell(page, { ...WIDE, stored: allOpen });
			await tool(page).focus();
			await type(page, await FIELDS[name].field(page), () =>
				resizeTo(page, width, 860),
			);
			await expect(region(page, name)).toHaveAttribute("role", "dialog");
			// The inspector's toggle is in the viewer, which lies behind the sheet.
			if (name === "inspector") await page.keyboard.press("Escape");
			else await toggle(page, name).first().click();
			await expect(region(page, name)).toBeHidden();
			await expect(tool(page)).toBeFocused();
		});

	test("typing in a document in the sidebar at 1360, then 1000: a document is typed in as a field is, and the sheet has the person in it", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await region(page, "sidebar").evaluate((el) => {
			const part = document.createElement("div");
			part.contentEditable = "true";
			part.setAttribute("aria-label", "A document");
			el.querySelector("[data-region-body]")?.prepend(part);
		});
		const text = page.getByLabel("A document");
		await text.focus();
		await page.keyboard.type("one ");
		await resizeTo(page, 1000, 860);
		await expect(region(page, "sidebar")).toHaveAttribute("role", "dialog");
		await page.keyboard.type("two");
		await expect(text).toHaveText("one two");
	});

	test("a row of the sidebar is not typed in: no sheet comes over the window", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await resource(page, 2).focus();
		await resizeTo(page, 1000, 860);
		await expect(region(page, "sidebar")).toBeHidden();
		await expect(page.locator("[data-slot=scrim]")).toHaveCount(0);
	});

	test("the message field and then a tool of the canvas: narrowed to 735, the canvas shows, with focus where it was", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await composer(page).focus();
		await tool(page).focus();
		await resizeTo(page, 735, 860);
		await expect(region(page, "canvas")).toBeVisible();
		await expect(region(page, "agent")).toBeHidden();
		await expect(tool(page)).toBeFocused();
	});

	for (const [last, shown] of [
		["the message field", "agent"],
		["the viewer", "canvas"],
		["nothing", "canvas"],
	] as const)
		test(`with focus in neither, the half that shows is the one that had it last: ${last}`, async ({
			page,
		}) => {
			await openShell(page, {
				...WIDE,
				// What an earlier day left there does not count.
				stored: { [layoutKey("alpha")]: { version: 1, main: "agent" } },
			});
			if (last === "the message field") await composer(page).focus();
			if (last === "the viewer") await tool(page).focus();
			await resource(page, 2).focus();
			await resizeTo(page, 735, 860);
			await expect(page.locator("[data-shell]")).toHaveAttribute(
				"data-main",
				shown,
			);
		});

	test("Agent, chosen on the switch, is shown again after the window was wide for a while", async ({
		page,
	}) => {
		await openShell(page, { width: 735, height: 860 });
		// With a key focus stays on the switch, and in neither half.
		await tool(page).focus();
		await half(page, /^Agent/).focus();
		await page.keyboard.press("Enter");
		await expect(half(page, /^Agent/)).toBeFocused();
		await resizeTo(page, 1360, 860);
		await resizeTo(page, 735, 860);
		await expect(region(page, "agent")).toBeVisible();
	});

	test("a window that changes nothing for the person stores nothing", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await tool(page).focus();
		for (const width of [1000, 735, 1000, 1360])
			await resizeTo(page, width, 860);
		expect(await storedLayout(page)).toBeNull();
	});
});

test.describe("the keys that go to a place", () => {
	test("Mod+L goes to the message field from anywhere, and shows the panel if it is hidden", async ({
		page,
	}) => {
		await openShell(page, {
			...WIDE,
			stored: {
				[layoutKey("alpha")]: {
					version: 1,
					agentOpen: false,
					dockOpen: true,
					dockView: "output",
				},
			},
		});
		await tool(page).focus();
		await page.keyboard.press(`${MOD}+L`);
		await expect(composer(page)).toBeFocused();
		// It is not a toggle.
		await page.keyboard.press(`${MOD}+L`);
		await expect(composer(page)).toBeFocused();
		// From an editor also when the editor binds it.
		const editor = page.getByLabel("Stand-in editor");
		await editor.evaluate((el) =>
			el
				.closest("[data-key-binds]")
				?.setAttribute("data-key-binds", "Mod+L Mod+B"),
		);
		await editor.focus();
		await page.keyboard.press(`${MOD}+L`);
		await expect(composer(page)).toBeFocused();
	});

	for (const system of ["mac", "other"] as const)
		test(`Mod+L in a terminal, ${system === "mac" ? "on macOS: Command+L is Studio's" : "on Windows and Linux: Ctrl+L is the terminal's, which clears itself with it"}`, async ({
			page,
		}) => {
			const mod = await actAs(page, system);
			await openShell(page, { ...WIDE, stored: allOpen });
			await terminal(page).focus();
			await page.keyboard.press(`${mod}+L`);
			const goes = system === "mac" ? composer(page) : terminal(page);
			await expect(goes).toBeFocused();
		});

	test("Mod+L below 868 px: from Canvas, and out of a sheet", async ({
		page,
	}) => {
		await openShell(page, { width: 735, height: 860 });
		await page.keyboard.press(`${MOD}+B`);
		await settle(page);
		await expect(region(page, "sidebar")).toBeVisible();
		await page.keyboard.press(`${MOD}+L`);
		await expect(composer(page)).toBeFocused();
		await expect(page.locator("[data-slot=scrim]")).toHaveCount(0);
		await page.keyboard.type("here");
		await expect(composer(page)).toHaveValue("here");
	});

	for (const [width, height] of [
		[1360, 860],
		[960, 1080],
		[600, 900],
	])
		test(`at ${width}, Mod+Shift+E goes to Explorer, to the row used last, from a terminal and an editor too`, async ({
			page,
		}) => {
			await openShell(page, {
				width,
				height,
				stored: {
					[layoutKey("alpha")]: {
						version: 1,
						sidebarOpen: false,
						sidebarView: "tools",
						dockOpen: true,
						dockView: "output",
					},
				},
			});
			await page.getByLabel("Stand-in editor").focus();
			await page.keyboard.press(`${MOD}+Shift+E`);
			await expect(
				page.getByRole("button", { name: "A folder" }),
			).toBeFocused();
			await resource(page, 2).focus();
			if (width >= 868) {
				if (width < 1180) await page.keyboard.press("Escape");
				await terminal(page).focus();
			} else await page.keyboard.press("Escape");
			await page.keyboard.press(`${MOD}+Shift+E`);
			await expect(resource(page, 2)).toBeFocused();
			// It is not a toggle.
			await page.keyboard.press(`${MOD}+Shift+E`);
			await expect(resource(page, 2)).toBeFocused();
		});

	test("a divider is not the row used last: Mod+Shift+E goes to the row", async ({
		page,
	}) => {
		await openShell(page, WIDE);
		await resource(page, 2).focus();
		await page.getByRole("separator", { name: "Sidebar width" }).focus();
		await tool(page).focus();
		await page.keyboard.press(`${MOD}+Shift+E`);
		await expect(resource(page, 2)).toBeFocused();
	});

	test("a view that nothing has registered has no key", async ({ page }) => {
		await openShell(page, { ...WIDE, hosted: ["dock"] });
		await tool(page).focus();
		for (const key of ["L", "Shift+E", "Shift+F"])
			await page.keyboard.press(`${MOD}+${key}`);
		await expect(tool(page)).toBeFocused();
		expect(await storedLayout(page)).toBeNull();
	});
});

test.describe("opening a resource from Explorer", () => {
	for (const [width, height] of [
		[1360, 860],
		[960, 1080],
		[720, 900],
	])
		for (const how of ["Enter", "a click"] as const)
			test(`at ${width}, by ${how}`, async ({ page }) => {
				await openShell(page, { width, height });
				await composerOrTool(page, width).focus();
				if (width < 1180) await page.keyboard.press(`${MOD}+B`);
				await settle(page);
				const row = resource(page, 2);
				if (how === "Enter") {
					await row.focus();
					await page.keyboard.press("Enter");
				} else await row.click();
				await expect(page.locator("[data-opened]")).toHaveText(
					"Opened: Resource 2",
				);
				if (width >= 1180 && how === "a click") {
					// The arrow keys go on from there.
					await page.waitForTimeout(300);
					await expect(row).toBeFocused();
					return;
				}
				await expect(tool(page)).toBeFocused();
				if (width < 1180) await expect(region(page, "sidebar")).toBeHidden();
				// A second Enter presses nothing there.
				await page.evaluate(() =>
					document.addEventListener("click", () => {
						document.body.dataset.pressed = "yes";
					}),
				);
				await page.keyboard.press("Enter");
				await expect(page.locator("body")).not.toHaveAttribute(
					"data-pressed",
					/./,
				);
			});
});

/** Where the person was before: somewhere that is not the viewer, where there is such a place. */
const composerOrTool = (page: Page, width: number) =>
	width >= 868
		? composer(page)
		: page.getByRole("button", { name: "Reset layout" });

test("below 720 px the menu offers all that is on the rail, with its keys, and Settings last", async ({
	page,
}) => {
	await openShell(page, { width: 720, height: 800 });
	const rail = await region(page, "rail")
		.getByRole("button")
		.evaluateAll((all) =>
			all.map((el) => [
				el.getAttribute("aria-label"),
				el.getAttribute("aria-keyshortcuts"),
			]),
		);
	expect(rail.map(([name]) => name)).toEqual([
		"Explorer",
		"Tools",
		"Search",
		"Settings",
	]);
	await resizeTo(page, 719, 800);
	await page.getByRole("button", { name: "Menu", exact: true }).click();
	const items = page.getByRole("menuitem");
	expect(
		await items.evaluateAll((all) =>
			all.map((el) => [
				el.querySelector("span")?.textContent,
				el.getAttribute("aria-keyshortcuts"),
			]),
		),
	).toEqual(rail);
	await expect(
		page.locator('[role="separator"] + [role="menuitem"]'),
	).toContainText("Settings");
	await items.last().click();
	await expect(page.locator("body")).toHaveAttribute(
		"data-stand-in-action",
		"settings",
	);
});
