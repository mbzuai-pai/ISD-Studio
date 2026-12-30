// When the focus ring shows, and where (docs/design/design-system.md, section 8). It shows while the person's last act was a
// key. After a press with a mouse it waits for the next key, on whatever has focus by then.
import { expect, type Page, test } from "@playwright/test";
import {
	DEV,
	layoutKey,
	MOD,
	messageField,
	openShell,
	region,
	settle,
	THEMES,
	toggle,
} from "./shell-page";

test.use({ baseURL: DEV });

const composer = messageField;
const tool = (page: Page) =>
	page.getByRole("button", { name: "Stand-in tool" });

/** What has focus, and whether it shows a ring. */
const focus = (page: Page) =>
	page.evaluate(() => {
		const el = document.activeElement as HTMLElement;
		const name =
			el.dataset.region ?? el.getAttribute("aria-label") ?? el.textContent;
		const s = getComputedStyle(el);
		const width =
			s.outlineStyle === "solid" ? Number.parseFloat(s.outlineWidth) : 0;
		return `${name}: ${width >= 2 ? "a ring" : width > 0 ? "a line" : "no ring"}`;
	});

test.describe("after a press with the mouse", () => {
	const all = {
		[layoutKey("alpha")]: { version: 1, dockOpen: true, inspectorOpen: true },
	};

	test("a row that was clicked shows none; Shift alone does not bring it, the next key does", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.getByRole("button", { name: "Resource 2, 26 nt" }).click();
		expect(await focus(page)).toBe("Resource 2, 26 nt, in view: no ring");
		for (const key of ["Shift", "Alt", "Meta", "Control"]) {
			await page.keyboard.press(key);
			expect(await focus(page), key).toBe(
				"Resource 2, 26 nt, in view: no ring",
			);
		}
		await page.keyboard.press("ArrowDown");
		expect(await focus(page)).toMatch(/: a ring$/);
		// And a click takes it away again.
		await page.getByRole("button", { name: "Resource 3, 3D" }).click();
		expect(await focus(page)).toBe("Resource 3, 3D, in view: no ring");
		await page.keyboard.press("Tab");
		// The next stop is the row's own menu.
		expect(await focus(page)).toBe("Actions for Resource 3: a ring");
	});

	for (const [what, act] of [
		["a toggle", (page: Page) => toggle(page, "agent").click()],
	] as const)
		test(`focus that Studio moves because of ${what} shows none until the next key`, async ({
			page,
		}) => {
			await openShell(page, { width: 1360, height: 860, stored: all });
			await tool(page).focus();
			await composer(page).focus();
			await act(page);
			await expect(tool(page)).toBeFocused();
			expect(await focus(page)).toBe("Stand-in tool: no ring");
			await page.keyboard.press("Shift");
			expect(await focus(page)).toBe("Stand-in tool: no ring");
			await page.keyboard.press("ArrowRight");
			expect(await focus(page)).toMatch(/: a ring$/);
		});

	test("the canvas itself shows nothing either, and its line from the next key", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await composer(page).click();
		await toggle(page, "agent").click();
		await expect.poll(() => focus(page)).toBe("canvas: no ring");
		await page.keyboard.press("ArrowDown");
		expect(await focus(page)).toBe("canvas: a line");
	});

	test("a sheet that opens has focus without a ring, and a row chosen in it leads to a viewer without one", async ({
		page,
	}) => {
		await openShell(page, { width: 960, height: 1080 });
		await toggle(page, "sidebar").click();
		await settle(page);
		expect(await focus(page)).toMatch(/: no ring$/);
		await page.getByRole("button", { name: "Resource 2, 26 nt" }).click();
		await expect(region(page, "sidebar")).toBeHidden();
		await expect.poll(() => focus(page)).toMatch(/: no ring$/);
		await page.keyboard.press("Tab");
		expect(await focus(page)).toMatch(/: a ring$/);
	});

	test("a field shows it all the same: it says where the text goes", async ({
		page,
	}) => {
		await openShell(page, { width: 1360, height: 860 });
		await page.getByLabel("Stand-in sidebar field").click();
		expect(await focus(page)).toBe("Stand-in sidebar field: a ring");
	});
});

test("after a key, focus that Studio moves shows its ring", async ({
	page,
}) => {
	await openShell(page, { width: 1360, height: 860 });
	// The mouse first, or this tests nothing.
	await tool(page).click();
	await composer(page).click();
	await page.keyboard.press(`${MOD}+Shift+A`);
	await expect(tool(page)).toBeFocused();
	expect(await focus(page)).toBe("Stand-in tool: a ring");
});

test("a sheet is a dialog that asks nothing: opened with the mouse it waits for a key, opened with a key it shows the ring", async ({
	page,
}) => {
	await openShell(page, { width: 960, height: 1080 });
	const sheet = page.getByRole("dialog");
	await toggle(page, "sidebar").click();
	await expect(sheet).toBeVisible();
	await expect.poll(() => focus(page)).toMatch(/: no ring$/);
	expect(
		await page.evaluate(
			() => !!document.activeElement?.closest('[role="dialog"]'),
		),
	).toBe(true);
	await page.keyboard.press("Escape");
	await expect(sheet).toHaveCount(0);
	await page.keyboard.press(`${MOD}+B`);
	await expect(sheet).toBeVisible();
	await expect.poll(() => focus(page)).toMatch(/: a ring$/);
});

for (const theme of THEMES)
	test(`a region that has focus draws a faint line inside its edge, and a part that scrolls its ring, on all four sides (${theme})`, async ({
		page,
	}) => {
		await openShell(page, {
			width: 1360,
			height: 860,
			theme,
			stored: {
				[layoutKey("alpha")]: {
					version: 1,
					dockOpen: true,
					inspectorOpen: true,
				},
			},
		});
		await page.keyboard.press("F9");
		const rings = await page.evaluate(() => {
			const scrolls = (el: Element) =>
				/auto|scroll/.test(
					getComputedStyle(el).overflowX + getComputedStyle(el).overflowY,
				);
			return (
				[...document.querySelectorAll<HTMLElement>("[data-shell] *")]
					.filter((el) => el.dataset.region !== undefined || scrolls(el))
					// A field scrolls too, and is a control like any other. What only takes room, the copy under it, has no focus.
					.filter(
						(el) =>
							el.checkVisibility({ visibilityProperty: true }) &&
							!el.matches("textarea"),
					)
					.map((el) => {
						if (!el.hasAttribute("tabindex")) el.tabIndex = -1;
						el.focus({ focusVisible: true } as FocusOptions);
						const s = getComputedStyle(el);
						const kind = el.dataset.region ?? "a part that scrolls";
						const tone = (name: string) => {
							const probe = document.createElement("i");
							probe.style.color = `var(${name})`;
							el.append(probe);
							const { color } = getComputedStyle(probe);
							probe.remove();
							return color;
						};
						const colour = ["--outline", "--ring"].find(
							(name) => tone(name) === s.outlineColor,
						);
						return `${kind}: ${s.outlineStyle} ${s.outlineWidth} ${s.outlineOffset} ${colour}`;
					})
			);
		});
		expect(rings.filter((r) => r.startsWith("a part")).length).toBeGreaterThan(
			3,
		);
		expect(rings.length).toBeGreaterThan(10);
		expect(
			rings.filter(
				(r) =>
					!r.endsWith(
						r.startsWith("a part")
							? ": solid 2px -2px --ring"
							: ": solid 1px -1px --outline",
					),
			),
		).toEqual([]);
	});
