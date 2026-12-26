import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
	focusAfterRemoval,
	focusSettled,
	focusWithRing,
	ignoreActivationKeys,
	nextFocusIndex,
	removalCandidates,
	showRing,
} from "../src/design-system/focus";
import {
	formatShortcut,
	matchesShortcut,
	parseShortcut,
	removeKey,
	spokenShortcut,
} from "../src/design-system/shortcuts";
import { DEV } from "./components-page";

// The focus and keyboard conventions of docs/design/design-system.md section 8 and docs/design/workspace-interaction.md
// section 11: the shared focus styles, the focus helpers and the shortcut helpers.

const read = (name: string) =>
	readFileSync(
		new URL(`../src/design-system/${name}`, import.meta.url),
		"utf8",
	);
const tokens = read("tokens.css");
const focus = read("focus.css");

type Helpers = typeof import("../src/design-system/focus");

// The helpers' source, defined as globals in the page: they use nothing but the DOM and each other.
const helperSource = [
	nextFocusIndex,
	showRing,
	focusWithRing,
	focusSettled,
	removalCandidates,
	focusAfterRemoval,
	ignoreActivationKeys,
]
	.map((f) => f.toString())
	.join("\n");

async function load(page: Page, body: string, theme = "dark") {
	await page.setContent(
		`<!doctype html><html data-theme="${theme}"><head><style>${tokens}${focus}
			body { font: 13px sans-serif; }
			.scroller { height: 60px; overflow: auto; width: 160px; }
		</style></head><body>${body}</body></html>`,
	);
	await page.addScriptTag({ content: helperSource });
}

const outline = (page: Page, selector: string) =>
	page.evaluate((s) => {
		const style = getComputedStyle(document.querySelector(s) as Element);
		return {
			style: style.outlineStyle,
			width: style.outlineWidth,
			offset: style.outlineOffset,
			colour: style.outlineColor,
		};
	}, selector);

test.describe("focus styles", () => {
	for (const [theme, ring] of [
		["dark", "rgb(236, 236, 238)"], // --chalk
		["light", "rgb(23, 25, 29)"], // --chalk
	] as const) {
		test(`keyboard focus is a solid 2 px outline in --ring with a 2 px gap (${theme})`, async ({
			page,
		}) => {
			await load(page, `<button id="b">Run</button>`, theme);
			await page.keyboard.press("Tab");
			expect(await outline(page, "#b")).toEqual({
				style: "solid",
				width: "2px",
				offset: "2px",
				colour: ring,
			});
		});
	}

	test("the ring follows the theme without a reload", async ({ page }) => {
		await load(page, `<button id="b">Run</button>`, "dark");
		await page.keyboard.press("Tab");
		await page.evaluate(() =>
			document.documentElement.setAttribute("data-theme", "light"),
		);
		expect((await outline(page, "#b")).colour).toBe("rgb(23, 25, 29)");
	});

	test("the ring is an outline, so that it survives forced colours", async ({
		page,
	}) => {
		await page.emulateMedia({ forcedColors: "active" });
		await load(page, `<button id="b">Run</button>`);
		await page.keyboard.press("Tab");
		const o = await outline(page, "#b");
		expect(o.style).toBe("solid");
		expect(o.width).toBe("2px");
	});

	test("a pointer press does not show the ring, and focus that Studio moved after a key does", async ({
		page,
	}) => {
		await load(page, `<button id="b">Run</button><h2 id="h">Heading</h2>`);
		await page.locator("#b").click();
		expect((await outline(page, "#b")).style).toBe("none");
		await page.evaluate(() =>
			(window as unknown as Helpers).focusWithRing(
				document.getElementById("b") as HTMLElement,
			),
		);
		expect((await outline(page, "#b")).style).toBe("solid");
		// A heading takes focus through tabindex -1 and shows the ring while it is marked; the mark goes on blur.
		await page.evaluate(() =>
			(window as unknown as Helpers).focusWithRing(
				document.getElementById("h") as HTMLElement,
			),
		);
		await expect(page.locator("#h")).toHaveAttribute("tabindex", "-1");
		await expect(page.locator("#h")).toHaveAttribute("data-focus-moved", "");
		expect((await outline(page, "#h")).style).toBe("solid");
		await page.locator("#b").focus();
		await expect(page.locator("#h")).not.toHaveAttribute(
			"data-focus-moved",
			"",
		);
	});

	for (const [role, shown, what] of [
		["alertdialog", "solid", "a dialog that asks shows at once"],
		["dialog", "none", "any other dialog shows from the next key"],
	] as const)
		test(`after a press, the ring of what Studio focused in ${what}`, async ({
			page,
		}) => {
			await load(
				page,
				`<button id="outside">Open</button>
				<div role="${role}" id="box" tabindex="-1"><button id="safe">Keep it</button><button id="act">Remove</button></div>`,
			);
			const give = (id: string) =>
				page.evaluate((id) => {
					(window as unknown as Helpers).focusWithRing(
						document.getElementById(id) as HTMLElement,
					);
				}, id);
			const root = page.locator(":root");
			await root.evaluate((el) => el.setAttribute("data-pointer", ""));
			await give("safe");
			expect((await outline(page, "#safe")).style).toBe(shown);
			// What the mouse itself pressed shows none, in either kind; nor does what is outside, where focus goes back to.
			await page.locator("#act").click();
			await expect(page.locator("#act")).toBeFocused();
			expect((await outline(page, "#act")).style).toBe("none");
			await give("outside");
			expect((await outline(page, "#outside")).style).toBe("none");
			// After a key every one of them shows it.
			await root.evaluate((el) => el.removeAttribute("data-pointer"));
			for (const id of ["safe", "act", "outside"]) {
				await give(id);
				expect((await outline(page, `#${id}`)).style, id).toBe("solid");
			}
		});

	test("a scrolling part leaves room for the ring of what touches its edge", async ({
		page,
	}) => {
		await load(
			page,
			`<div class="scroller focus-room" id="s"><button id="first">First</button></div>`,
		);
		const padding = await page.evaluate(() => {
			const s = getComputedStyle(document.getElementById("s") as Element);
			return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft];
		});
		expect(padding).toEqual(["4px", "4px", "4px", "4px"]);
	});
});

test.describe("focus helpers", () => {
	// The helpers are globals in the page (see `load`).
	const call = <K extends keyof Helpers>(
		page: Page,
		name: K,
		...selectors: string[]
	) =>
		page.evaluate(
			({ name, selectors }) => {
				const fn = (
					window as unknown as Record<string, (...a: unknown[]) => unknown>
				)[name];
				return fn(...selectors.map((s) => document.querySelector(s)));
			},
			{ name, selectors },
		);
	const active = (page: Page) =>
		page.evaluate(() => document.activeElement?.id);

	test("focus moves to the next item, else the previous, else the owner", async ({
		page,
	}) => {
		await load(
			page,
			`<h3 id="owner">Tray</h3><ul><li><button id="a">a</button></li><li><button id="b">b</button></li><li><button id="c">c</button></li></ul>`,
		);
		const after = (removedIndex: number, ids: string[]) =>
			page.evaluate(
				({ removedIndex, ids }) => {
					const h = window as unknown as Helpers;
					const remaining = ids.map(
						(id) => document.getElementById(id) as HTMLElement,
					);
					return h.focusAfterRemoval(
						remaining,
						removedIndex,
						document.getElementById("owner") as HTMLElement,
					).id;
				},
				{ removedIndex, ids },
			);
		expect(await after(1, ["a", "c"])).toBe("c"); // the middle one went: the next takes its place
		expect(await active(page)).toBe("c");
		expect(await after(2, ["a", "b"])).toBe("b"); // the last one went: the previous
		expect(await after(0, [])).toBe("owner"); // the only one went: the list's owner
		expect(await active(page), "focus never falls to the page").toBe("owner");
		// The same rule as a pure function.
		expect(nextFocusIndex(2, 1)).toBe(1);
		expect(nextFocusIndex(2, 2)).toBe(1);
		expect(nextFocusIndex(0, 0)).toBe(-1);
	});

	test("an item that cannot take focus is skipped: earlier ones in reverse order, then the owner", async ({
		page,
	}) => {
		await load(
			page,
			`<h3 id="owner">Tray</h3><ul><li><button id="a">a</button></li><li><button id="b" disabled>b</button></li><li><button id="c" disabled>c</button></li><li><button id="d" style="display:none">d</button></li><li><button id="e">e</button></li></ul>`,
		);
		const after = (removedIndex: number, ids: string[]) =>
			page.evaluate(
				({ removedIndex, ids }) => {
					const h = window as unknown as Helpers;
					const remaining = ids.map(
						(id) => document.getElementById(id) as HTMLElement,
					);
					const got = h.focusAfterRemoval(
						remaining,
						removedIndex,
						document.getElementById("owner") as HTMLElement,
					);
					return {
						returned: got.tagName === "BODY" ? "body" : got.id,
						active: document.activeElement?.id || "body",
						marked: [...document.querySelectorAll("[data-focus-moved]")].map(
							(e) => e.id,
						),
					};
				},
				{ removedIndex, ids },
			);
		// The next item is disabled: the one before it takes the focus, and the disabled one is never marked.
		expect(await after(1, ["a", "c", "e"])).toEqual({
			returned: "a",
			active: "a",
			marked: ["a"],
		});
		// The next one is hidden and the two before it disabled: the earlier ones are tried in reverse order.
		expect(await after(3, ["a", "b", "c", "d"])).toEqual({
			returned: "a",
			active: "a",
			marked: ["a"],
		});
		// Nothing left can take focus: the owner, and focus is not on the page.
		expect(await after(1, ["b", "c", "d"])).toEqual({
			returned: "owner",
			active: "owner",
			marked: ["owner"],
		});
		// Not even the owner: the helper returns what really has focus, the page, and marks nothing.
		await page.evaluate(() => {
			(document.activeElement as HTMLElement).blur();
			(document.getElementById("owner") as HTMLElement).style.display = "none";
		});
		expect(await after(0, ["b"])).toEqual({
			returned: "body",
			active: "body",
			marked: [],
		});
	});

	test("focus that did not move leaves no ring marker and no tabindex behind", async ({
		page,
	}) => {
		await load(
			page,
			`<h3 id="h" style="display:none">Hidden heading</h3><button id="b" disabled>Off</button><h4 id="shown">Shown</h4>`,
		);
		expect(await call(page, "focusWithRing", "#h")).toBe(false);
		expect(await call(page, "focusWithRing", "#b")).toBe(false);
		expect(
			await page.evaluate(() =>
				["h", "b"].map((id) => {
					const e = document.getElementById(id) as HTMLElement;
					return [
						e.hasAttribute("data-focus-moved"),
						e.hasAttribute("tabindex"),
					];
				}),
			),
		).toEqual([
			[false, false],
			[false, false],
		]);
		// An element that does take focus is marked until it loses focus.
		expect(await call(page, "focusWithRing", "#shown")).toBe(true);
		expect(
			await page.evaluate(() =>
				document.getElementById("shown")?.hasAttribute("data-focus-moved"),
			),
		).toBe(true);
		await page.evaluate(() => (document.activeElement as HTMLElement).blur());
		expect(
			await page.evaluate(() =>
				document.getElementById("shown")?.hasAttribute("data-focus-moved"),
			),
		).toBe(false);
	});

	test("after Enter or Space, focus lands on a heading and never on a control", async ({
		page,
	}) => {
		await load(
			page,
			`<h2 id="h">Answered</h2><button id="b">Allow</button><textarea id="t"></textarea><a id="a" href="#x">Go</a><div id="r" role="button" tabindex="0">r</div><p id="p">You allowed this once</p>
			<ul id="tree" role="tree"><li id="ti" role="treeitem" tabindex="0">chapter</li></ul>
			<ul role="listbox"><li id="o" role="option" tabindex="0">one</li></ul>
			<div role="radiogroup"><span id="rd" role="radio" tabindex="0">r</span></div>
			<div id="sl" role="slider" tabindex="0"></div><input id="sp" type="number"><div id="sb" role="searchbox" tabindex="0"></div>
			<div role="grid"><div role="row"><span id="gc" role="gridcell" tabindex="0">cell</span></div></div>
			<button id="inb"><span id="sp1">Allow once</span></button><a href="#y"><h3 id="inh">A heading in a link</h3></a>
			<div id="plain">a div does nothing, but the document names none</div>
			<ul><li id="li">An item of a plain list</li></ul><div id="st" role="status">Saved</div><div id="nt" role="note">A note</div>`,
		);
		await page.locator("#b").focus();
		const refused = [
			"#b",
			"#t",
			"#a",
			"#r",
			"#ti", // a tree item: Enter opens it
			"#o",
			"#rd",
			"#sl",
			"#sp",
			"#sb",
			"#gc",
			"#sp1", // a span inside a button whose handler reacts to Enter
			"#inh", // a heading inside a link
			"#plain", // not an element the document names
		];
		for (const selector of refused)
			expect(await call(page, "focusSettled", selector), selector).toBe(false);
		expect(await active(page)).toBe("b");
		for (const selector of ["#p", "#h", "#li", "#st", "#nt"]) {
			expect(await call(page, "focusSettled", selector), selector).toBe(true);
			expect(await active(page)).toBe(selector.slice(1));
		}
	});

	test("a viewer that focus was sent to ignores Enter and Space for a while", async ({
		page,
	}) => {
		await load(page, `<div id="v" tabindex="0">viewer</div>`);
		await page.evaluate(() => {
			const h = window as unknown as Helpers;
			const v = document.getElementById("v") as HTMLElement;
			const keys: string[] = [];
			(window as unknown as { keys: string[] }).keys = keys;
			v.addEventListener("keydown", (e) => keys.push(e.key));
			h.ignoreActivationKeys(v, 400);
			v.focus();
		});
		await page.keyboard.press("Enter");
		await page.keyboard.press("Space");
		await page.keyboard.press("ArrowRight");
		await page.waitForTimeout(500);
		await page.keyboard.press("Enter");
		await page.keyboard.press("Space");
		// The arrow key was never guarded; Enter and Space count again once the time is up.
		expect(
			await page.evaluate(() => (window as unknown as { keys: string[] }).keys),
		).toEqual(["ArrowRight", "Enter", " "]);
	});
});

test.describe("shortcuts", () => {
	const key = (
		k: string,
		mods: Partial<
			Record<
				"ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "isComposing",
				boolean
			>
		> & { code?: string; keyCode?: number } = {},
	) => ({
		key: k,
		ctrlKey: false,
		metaKey: false,
		altKey: false,
		shiftKey: false,
		...mods,
	});

	test("Mod is Command on macOS and Control elsewhere", () => {
		expect(matchesShortcut(key("k", { metaKey: true }), "Mod+K", "mac")).toBe(
			true,
		);
		expect(matchesShortcut(key("k", { ctrlKey: true }), "Mod+K", "mac")).toBe(
			false,
		);
		expect(matchesShortcut(key("k", { ctrlKey: true }), "Mod+K", "other")).toBe(
			true,
		);
		expect(matchesShortcut(key("k", { metaKey: true }), "Mod+K", "other")).toBe(
			false,
		);
		// Ctrl is Control on every platform: Ctrl+Tab.
		expect(
			matchesShortcut(key("Tab", { ctrlKey: true }), "Ctrl+Tab", "mac"),
		).toBe(true);
	});

	test("a row is removed by Delete everywhere, and on macOS also by Command+Backspace", () => {
		expect(removeKey(key("Delete"), "mac")).toBe(true);
		expect(removeKey(key("Delete"), "other")).toBe(true);
		expect(removeKey(key("Backspace", { metaKey: true }), "mac")).toBe(true);
		// The key labelled "delete" on a Mac sends Backspace: alone it is not a removal, and Control+Backspace is not Command.
		expect(removeKey(key("Backspace"), "mac")).toBe(false);
		expect(removeKey(key("Backspace", { ctrlKey: true }), "mac")).toBe(false);
		// Elsewhere Backspace is not a removal either, and Command is not a key there.
		expect(removeKey(key("Backspace", { metaKey: true }), "other")).toBe(false);
		expect(removeKey(key("Backspace", { ctrlKey: true }), "other")).toBe(false);
		// A modifier turns Delete into another shortcut.
		expect(removeKey(key("Delete", { shiftKey: true }), "mac")).toBe(false);
		expect(removeKey(key("Delete", { metaKey: true }), "mac")).toBe(false);
	});

	test("modifiers match exactly: Mod+Shift+A is never also Mod+A", () => {
		const shifted = key("A", { metaKey: true, shiftKey: true });
		expect(matchesShortcut(shifted, "Mod+Shift+A", "mac")).toBe(true);
		expect(matchesShortcut(shifted, "Mod+A", "mac")).toBe(false);
		expect(
			matchesShortcut(key("a", { metaKey: true }), "Mod+Shift+A", "mac"),
		).toBe(false);
		expect(
			matchesShortcut(
				key("a", { metaKey: true, altKey: true }),
				"Mod+A",
				"mac",
			),
		).toBe(false);
		expect(matchesShortcut(key("F6"), "F6", "other")).toBe(true);
		expect(matchesShortcut(key("F6", { shiftKey: true }), "F6", "other")).toBe(
			false,
		);
		expect(
			matchesShortcut(key("F6", { shiftKey: true }), "Shift+F6", "other"),
		).toBe(true);
	});

	test("nothing matches while text is being composed", () => {
		expect(
			matchesShortcut(key("Enter", { isComposing: true }), "Enter", "mac"),
		).toBe(false);
		// WebKit sends the Enter that commits the text after compositionend: isComposing is false, keyCode is 229.
		expect(
			matchesShortcut(key("Enter", { keyCode: 229 }), "Enter", "mac"),
		).toBe(false);
		expect(
			matchesShortcut(
				key("Enter", { metaKey: true, keyCode: 229 }),
				"Mod+Enter",
				"mac",
			),
		).toBe(false);
		expect(matchesShortcut(key("Enter", { keyCode: 13 }), "Enter", "mac")).toBe(
			true,
		);
		expect(matchesShortcut(key("Enter"), "Enter", "mac")).toBe(true);
	});

	test("a character key does not depend on Shift: + is typed with it, and the keypad's + is not", () => {
		// A US keyboard types + with Shift, the keypad without; Alt++ and a bare + must match both.
		const typed = key("+", { shiftKey: true, altKey: true, code: "Equal" });
		const keypad = key("+", { altKey: true, code: "NumpadAdd" });
		for (const platform of ["other", "mac"] as const) {
			expect(matchesShortcut(typed, "Alt++", platform), platform).toBe(true);
			expect(matchesShortcut(keypad, "Alt++", platform), platform).toBe(true);
		}
		expect(matchesShortcut(key("+", { shiftKey: true }), "+", "other")).toBe(
			true,
		);
		expect(matchesShortcut(key("+"), "+", "other")).toBe(true);
		expect(matchesShortcut(key("-"), "Alt+-", "other")).toBe(false); // Alt is needed
		expect(
			matchesShortcut(
				key("-", { altKey: true, code: "Minus" }),
				"Alt+-",
				"other",
			),
		).toBe(true);
		expect(
			matchesShortcut(
				key("0", { altKey: true, code: "Digit0" }),
				"Alt+0",
				"other",
			),
		).toBe(true);
		// = and + are different characters: Mod+= is not Mod+Shift+=, which types +.
		expect(matchesShortcut(key("=", { metaKey: true }), "Mod+=", "mac")).toBe(
			true,
		);
		expect(
			matchesShortcut(
				key("+", { metaKey: true, shiftKey: true }),
				"Mod+=",
				"mac",
			),
		).toBe(false);
		// A named key and a letter still match Shift exactly.
		expect(
			matchesShortcut(
				key("ArrowLeft", { altKey: true, shiftKey: true }),
				"Alt+ArrowLeft",
				"other",
			),
		).toBe(false);
		expect(
			matchesShortcut(
				key("ArrowLeft", { altKey: true }),
				"Alt+ArrowLeft",
				"mac",
			),
		).toBe(true);
	});

	test("on macOS, Option changes the character, so Alt+-, Alt++ and Alt+0 match the physical key", () => {
		// What a Mac types with Option held on a US layout.
		const minus = key("–", { altKey: true, code: "Minus" });
		const plus = key("±", { altKey: true, shiftKey: true, code: "Equal" });
		const reset = key("º", { altKey: true, code: "Digit0" });
		expect(matchesShortcut(minus, "Alt+-", "mac")).toBe(true);
		expect(matchesShortcut(plus, "Alt++", "mac")).toBe(true);
		expect(matchesShortcut(reset, "Alt+0", "mac")).toBe(true);
		// Each only matches its own key.
		expect(matchesShortcut(minus, "Alt+0", "mac")).toBe(false);
		expect(matchesShortcut(minus, "Alt++", "mac")).toBe(false);
		expect(matchesShortcut(reset, "Alt+-", "mac")).toBe(false);
		// Option+= types ≠ and is not Alt++, which needs Shift on the = key.
		const equals = key("≠", { altKey: true, code: "Equal" });
		expect(matchesShortcut(equals, "Alt++", "mac")).toBe(false);
		expect(matchesShortcut(equals, "Alt+=", "mac")).toBe(true);
		// Not on other platforms, where Alt does not change the character; and not without Option.
		expect(matchesShortcut(minus, "Alt+-", "other")).toBe(false);
		expect(matchesShortcut(key("–", { code: "Minus" }), "Alt+-", "mac")).toBe(
			false,
		);
		// The modifiers are still exact: Command with Option is another shortcut.
		expect(
			matchesShortcut(
				key("–", { altKey: true, metaKey: true, code: "Minus" }),
				"Alt+-",
				"mac",
			),
		).toBe(false);
		// A letter keeps its Shift: Option+A types å.
		const a = key("å", { altKey: true, code: "KeyA" });
		expect(matchesShortcut(a, "Alt+A", "mac")).toBe(true);
		expect(matchesShortcut(a, "Alt+Shift+A", "mac")).toBe(false);
	});

	test("the keys of the document's table parse", () => {
		for (const text of [
			"Mod+K",
			"Mod+Shift+P",
			"Mod+Shift+E",
			"Mod+/",
			"Mod+,",
			"Mod+.",
			"Mod+=",
			"Mod+-",
			"Mod+0",
			"Mod+\\",
			"Mod+1",
			"Ctrl+Tab",
			"Ctrl+Shift+Tab",
			"F6",
			"Shift+F6",
			"Escape",
			"Enter",
			"Alt+ArrowLeft",
			"Alt++",
			"Alt+-",
		])
			expect(() => parseShortcut(text), text).not.toThrow();
		expect(parseShortcut("Alt++")).toMatchObject({ key: "+", alt: true });
	});

	test("Shift is written with a letter or a named key, not with a character", () => {
		expect(() => parseShortcut("Shift+=")).toThrow(/Shift with a character/);
		expect(() => parseShortcut("Mod+Shift+1")).toThrow(
			/Shift with a character/,
		);
		for (const text of [
			"Mod+Shift+A",
			"Shift+F6",
			"Shift+Enter",
			"Shift+Space",
		])
			expect(() => parseShortcut(text), text).not.toThrow();
	});

	test("what names no key is not a shortcut: it would match nothing, without a word", () => {
		for (const text of [
			"Cmd+B",
			"mod+b",
			"Mod-b",
			"Mod+B,",
			"Mod+B,Mod+I",
			"Mod+f6",
			"⌘B",
		])
			expect(() => parseShortcut(text), text).toThrow(/not the name of a key/);
	});

	test("no shortcut uses Control and Alt together", () => {
		expect(() => parseShortcut("Ctrl+Alt+K")).toThrow(/Control and Alt/);
		expect(() => parseShortcut("Mod+Alt+K")).toThrow(/Control and Alt/);
		expect(() => parseShortcut("Mod+Ctrl+K")).toThrow();
		expect(() => parseShortcut("Shift+Shift+K")).toThrow(/repeated/);
	});

	test("shortcuts are shown for the platform and spelled in words for announcements", () => {
		expect(formatShortcut("Mod+Shift+R", "mac")).toBe("⇧⌘R");
		expect(formatShortcut("Mod+Shift+R", "other")).toBe("Ctrl+Shift+R");
		expect(formatShortcut("Ctrl+Tab", "mac")).toBe("⌃Tab");
		expect(formatShortcut("Mod+Enter", "mac")).toBe("⌘↵");
		expect(spokenShortcut("Mod+Shift+R", "mac")).toBe("Shift Command R");
		expect(spokenShortcut("Mod+Shift+R", "other")).toBe("Control Shift R");
		expect(spokenShortcut("Mod+.", "mac")).toBe("Command period");
		// Keys are spelled in words: an arrow is "Left Arrow", not its code name.
		expect(spokenShortcut("Alt+ArrowLeft", "mac")).toBe("Option Left Arrow");
		expect(spokenShortcut("Alt+ArrowUp", "other")).toBe("Alt Up Arrow");
		expect(spokenShortcut("Alt+ArrowRight", "other")).toBe("Alt Right Arrow");
		expect(spokenShortcut("Alt+ArrowDown", "mac")).toBe("Option Down Arrow");
		expect(spokenShortcut("Alt++", "mac")).toBe("Option plus");
	});
});

test.describe("a dialog of the kit hands focus back", () => {
	test.use({ baseURL: DEV });
	const open = async (page: Page) => {
		await page.goto("/?kit");
		await page
			.getByRole("button", { name: "Open dialog" })
			.click({ timeout: 30_000 });
		await expect(page.getByRole("dialog")).toBeVisible();
	};

	test("to the button that opened it", async ({ page }) => {
		await open(page);
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: "Open dialog" }),
		).toBeFocused();
	});

	test("but not from a person who has gone on by then", async ({ page }) => {
		await open(page);
		const on = page.locator("button", { hasText: "Popover" });
		// It hands focus back in a timer, once it has gone from the page. The person is somewhere else by then.
		await on.evaluate((el: HTMLElement) => {
			new MutationObserver((_, watch) => {
				if (document.querySelector('[role="dialog"]')) return;
				watch.disconnect();
				el.focus();
			}).observe(document.body, { childList: true, subtree: true });
		});
		await page.keyboard.press("Escape");
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await page.waitForTimeout(100);
		await expect(on).toBeFocused();
	});
});
