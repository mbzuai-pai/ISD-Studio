import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import {
	focusAfterRemoval,
	focusSettled,
	focusWithRing,
	ignoreActivationKeys,
	nextFocusIndex,
} from "../src/design-system/focus";
import {
	formatShortcut,
	matchesShortcut,
	parseShortcut,
	spokenShortcut,
} from "../src/design-system/shortcuts";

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
	focusWithRing,
	focusSettled,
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
		["dark", "rgb(254, 208, 211)"], // --ramp-1
		["light", "rgb(173, 52, 72)"], // --ramp-5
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
		expect((await outline(page, "#b")).colour).toBe("rgb(173, 52, 72)");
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

	test("a pointer press does not show the ring, and focus that Studio moved always does", async ({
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

	test("after Enter or Space, focus lands on a heading and never on a control", async ({
		page,
	}) => {
		await load(
			page,
			`<h2 id="h">Answered</h2><button id="b">Allow</button><textarea id="t"></textarea><a id="a" href="#x">Go</a><div id="r" role="button" tabindex="0">r</div><p id="p">You allowed this once</p>`,
		);
		await page.locator("#b").focus();
		for (const refused of ["#b", "#t", "#a", "#r"])
			expect(await call(page, "focusSettled", refused), refused).toBe(false);
		expect(await active(page)).toBe("b");
		expect(await call(page, "focusSettled", "#p")).toBe(true);
		expect(await active(page)).toBe("p");
		expect(await call(page, "focusSettled", "#h")).toBe(true);
		expect(await active(page)).toBe("h");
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
		> = {},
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
		expect(matchesShortcut(key("Enter"), "Enter", "mac")).toBe(true);
	});

	test("the keys of the document's table parse", () => {
		for (const text of [
			"Mod+K",
			"Mod+Shift+P",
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
		expect(spokenShortcut("Alt+ArrowLeft", "mac")).toBe("Option ArrowLeft");
	});
});
