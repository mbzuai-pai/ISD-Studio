import { expect, type Locator, type Page, test } from "@playwright/test";
import {
	DEV,
	layoutKey,
	MOD,
	noticesErrors,
	openShell,
	region,
	settle,
	storedLayout,
} from "./shell-page";

noticesErrors();

// The sidebar (docs/design/design-system.md, section 4): the project and the commands at its head, sections that fold, rows with
// one quiet value and a menu, and Settings and the theme at its foot.

const sidebar = (page: Page) => region(page, "sidebar");
const section = (page: Page, name: string) =>
	sidebar(page).locator(`[data-section="${name}"]`);
const heading = (page: Page, name: string) =>
	section(page, name).getByRole("button", { name, exact: true });
const row = (page: Page, name: string) =>
	sidebar(page).getByRole("button", { name, exact: true });
const trace = (page: Page, what: "opened" | "standInAction") =>
	page.evaluate((key) => document.body.dataset[key], what);
const opacityOf = (page: Page, name: string) =>
	row(page, name).evaluate((el) => Number(getComputedStyle(el).opacity));

/** Where it is drawn. */
async function box(el: Locator) {
	const b = await el.boundingBox();
	if (!b) throw new Error(`${el} is not drawn`);
	return b;
}

test.use({ baseURL: DEV });
test.beforeEach(({ page }) => openShell(page, { width: 1360, height: 860 }));

test.describe("sections", () => {
	test("each is a heading with a list of its own, in one order", async ({
		page,
	}) => {
		const names = ["Sessions", "Data", "Artifacts", "Files", "Tools"];
		await expect(sidebar(page).getByRole("heading", { level: 2 })).toHaveText(
			names,
		);
		for (const name of names.slice(0, 4))
			await expect(
				section(page, name).getByRole("list", { name }),
			).toBeVisible();
		// Tools is folded until the person opens it.
		await expect(heading(page, "Tools")).toHaveAttribute(
			"aria-expanded",
			"false",
		);
		await expect(section(page, "Tools").getByRole("listitem")).toHaveCount(0);
	});

	test("a press on the heading folds it and unfolds it, by pointer and by key, and what is below moves up", async ({
		page,
	}) => {
		const data = heading(page, "Data");
		const before = (await box(data)).y;
		await heading(page, "Sessions").click();
		await expect(heading(page, "Sessions")).toHaveAttribute(
			"aria-expanded",
			"false",
		);
		await expect(
			row(page, "Agent 1 · Stand-in session, needs you"),
		).toBeHidden();
		expect((await box(data)).y).toBe(before - 64);
		await page.keyboard.press("Enter");
		await expect(
			row(page, "Agent 1 · Stand-in session, needs you"),
		).toBeVisible();
		expect((await box(data)).y).toBe(before);
	});

	test("what is folded is kept for this project, and another has its own", async ({
		page,
	}) => {
		await heading(page, "Data").click();
		await heading(page, "Tools").click();
		await expect
			.poll(async () => (await storedLayout(page))?.folded)
			.toEqual({ data: true, tools: false });
		await page.reload();
		await expect(heading(page, "Data")).toHaveAttribute(
			"aria-expanded",
			"false",
		);
		await expect(heading(page, "Tools")).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		await openShell(page, { width: 1360, height: 860, project: "beta" });
		await expect(heading(page, "Data")).toHaveAttribute(
			"aria-expanded",
			"true",
		);
	});

	test("a stored fold that is not one is passed over", async ({ page }) => {
		await openShell(page, {
			width: 1360,
			height: 860,
			stored: {
				[layoutKey("alpha")]: {
					version: 1,
					folded: { data: "yes", sessions: true },
				},
			},
		});
		await expect(heading(page, "Data")).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		await expect(heading(page, "Sessions")).toHaveAttribute(
			"aria-expanded",
			"false",
		);
	});
});

test.describe("rows", () => {
	test("the arrows go through the rows of every open section, Home and End to the first and the last", async ({
		page,
	}) => {
		await row(page, "Agent 1 · Stand-in session, needs you").focus();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		// Over the heading of Data to its first row.
		await expect(row(page, "A folder")).toBeFocused();
		await page.keyboard.press("ArrowUp");
		await expect(
			row(page, "Agent 2 · Another session with a long name, 1 d"),
		).toBeFocused();
		await page.keyboard.press("End");
		const last = section(page, "Files").getByRole("listitem").last();
		await expect(last.getByRole("button").first()).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(last.getByRole("button").first()).toBeFocused();
		await page.keyboard.press("Home");
		await expect(
			row(page, "Agent 1 · Stand-in session, needs you"),
		).toBeFocused();
		// A section that is folded is passed by.
		await heading(page, "Data").click();
		await row(page, "Agent 1 · Stand-in session, needs you").focus();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await expect(
			section(page, "Artifacts").getByRole("button").nth(1),
		).toBeFocused();
	});

	test("the right arrow opens a folder and goes into it, and the left one goes back and closes it; a row that is no folder does nothing with them", async ({
		page,
	}) => {
		const folder = row(page, "A folder");
		await folder.focus();
		await page.keyboard.press("ArrowRight");
		await expect(folder).toHaveAttribute("aria-expanded", "true");
		await expect(row(page, "In the folder 1")).toBeVisible();
		await page.keyboard.press("ArrowRight");
		await expect(row(page, "In the folder 1")).toBeFocused();
		await expect(folder).toHaveAttribute("aria-expanded", "true");
		await page.keyboard.press("ArrowLeft");
		await expect(folder).toBeFocused();
		await expect(folder).toHaveAttribute("aria-expanded", "true");
		// What is in it starts under the folder's name.
		const [outer, inner] = [
			await box(folder.locator("svg").first()),
			await box(row(page, "In the folder 1").locator("svg").first()),
		];
		expect(inner.x - outer.x).toBe(26);
		await page.keyboard.press("ArrowLeft");
		await expect(folder).toHaveAttribute("aria-expanded", "false");
		await row(page, "Resource 2, 26 nt").focus();
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("ArrowLeft");
		await expect(row(page, "Resource 2, 26 nt")).toBeFocused();
		expect(await trace(page, "opened")).toBeUndefined();
	});

	test("each list is one stop of Tab, on the row used last, with that row's menu after it", async ({
		page,
	}) => {
		const focused = () =>
			page.evaluate(
				() =>
					document.activeElement?.getAttribute("aria-label") ??
					document.activeElement?.textContent,
			);
		await heading(page, "Data").focus();
		await page.keyboard.press("Tab");
		const menu = await focused();
		if (menu === "Data menu") await page.keyboard.press("Tab");
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await expect(row(page, "Resource 2, 26 nt")).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(row(page, "Actions for Resource 2")).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(heading(page, "Artifacts")).toBeFocused();
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Shift+Tab");
		await expect(row(page, "Resource 2, 26 nt")).toBeFocused();
	});

	test("the row's menu shows while it is pointed at or has focus, in the value's place, and nothing else of the row moves", async ({
		page,
	}) => {
		// The name changes when it comes into view.
		const at = sidebar(page).getByRole("button", { name: /^Resource 2,/ });
		const name = at.getByText("Resource 2", { exact: true });
		const value = at.locator("[data-slot=row-value]");
		const [height, x] = [(await box(at)).height, (await box(name)).x];
		expect(await opacityOf(page, "Actions for Resource 2")).toBe(0);
		await expect(value).toBeVisible();
		await at.hover();
		expect(await opacityOf(page, "Actions for Resource 2")).toBe(1);
		await expect(value).toHaveCSS("opacity", "0");
		expect((await box(at)).height).toBe(height);
		expect((await box(name)).x).toBe(x);
		await page.mouse.move(700, 400);
		expect(await opacityOf(page, "Actions for Resource 2")).toBe(0);
		await at.focus();
		expect(await opacityOf(page, "Actions for Resource 2")).toBe(1);
		// Selecting it changes no height either.
		await at.click();
		await expect(at).toHaveAttribute("aria-current", "true");
		expect((await box(at)).height).toBe(height);
	});

	test("the row of what is in front says so and has the wash, and so has the session in the panel, which needs no words", async ({
		page,
	}) => {
		const washed = () =>
			sidebar(page)
				.locator("[aria-current]")
				.evaluateAll((all) =>
					all.map((el) => {
						const s = getComputedStyle(el.closest("li") as Element);
						const probe = document.createElement("i");
						probe.style.backgroundColor = "var(--select-wash)";
						el.append(probe);
						const wash = getComputedStyle(probe).backgroundColor;
						probe.remove();
						return `${el.getAttribute("aria-label")}: ${s.backgroundColor === wash ? "wash" : "none"}`;
					}),
				);
		expect(await washed()).toEqual([
			"Agent 1 · Stand-in session, needs you: wash",
			"Stand-in viewer, 72 nt, in view: wash",
		]);
		await expect(
			row(page, "Stand-in viewer, 72 nt, in view").locator(
				"[data-slot=row-value]",
			),
		).toHaveText("72 nt");
		await row(page, "Resource 2, 26 nt").click();
		expect(await washed()).toEqual([
			"Agent 1 · Stand-in session, needs you: wash",
			"Resource 2, 26 nt, in view: wash",
		]);
	});

	test("the value gives way to the name; a name that is still cut is whole in a tooltip, by the pointer and by a key, and one that is whole has none", async ({
		page,
	}) => {
		const long = row(page, "Agent 2 · Another session with a long name, 1 d");
		const tip = page.locator('[data-slot="tooltip-content"]');
		const seen = (at: typeof long) =>
			at.locator("[data-slot=row-value]").evaluate((el) => {
				const [a, b] = [
					el.getBoundingClientRect(),
					(el.parentElement as Element).getBoundingClientRect(),
				];
				return a.top < b.bottom - 1;
			});
		expect(await seen(long)).toBe(false);
		expect(await seen(row(page, "Resource 2, 26 nt"))).toBe(true);
		// The date is there for whoever does not see it.
		await expect(long).toHaveAccessibleDescription(
			"Last used on 24 December 2026",
		);
		await long.hover();
		await expect(tip).toHaveText("Agent 2 · Another session with a long name");
		await page.mouse.move(700, 400, { steps: 8 });
		await expect(tip).toHaveCount(0);
		await row(page, "Resource 2, 26 nt").hover();
		await page.waitForTimeout(700);
		await expect(tip).toHaveCount(0);
		await row(page, "Agent 1 · Stand-in session, needs you").focus();
		await page.keyboard.press("ArrowDown");
		await expect(tip).toHaveText("Agent 2 · Another session with a long name");
		await page.keyboard.press("ArrowDown");
		await expect(tip).toHaveCount(0);
		// Where there is room for both, both are there.
		await openShell(page, {
			width: 1360,
			height: 860,
			stored: { [layoutKey("alpha")]: { version: 1, sidebarWidth: 400 } },
		});
		expect(await seen(long)).toBe(true);
	});

	test("its menu opens from its button and by the right button, and gives focus back", async ({
		page,
	}) => {
		await row(page, "Resource 2, 26 nt").hover();
		await row(page, "Actions for Resource 2").click();
		await page.getByRole("menuitem", { name: "Stand-in action" }).click();
		expect(await trace(page, "standInAction")).toBeTruthy();
		await page.evaluate(() => {
			document.body.dataset.standInAction = "";
		});
		await row(page, "Resource 3, 3D").click({ button: "right" });
		await page.getByRole("menuitem", { name: "Stand-in action" }).click();
		expect(await trace(page, "standInAction")).toBeTruthy();
		// The right button opened the menu and not the resource.
		expect(await trace(page, "opened")).toBeUndefined();
		// Focus comes back a moment after the menu has gone, and would take it from the next one.
		await expect(row(page, "Resource 3, 3D")).toBeFocused();
		await row(page, "Resource 4, 28 nt").focus();
		await page.keyboard.press("Tab");
		await page.keyboard.press("Enter");
		await expect(page.getByRole("menu")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(row(page, "Actions for Resource 4")).toBeFocused();
	});

	test("a session that waits says so in words, in its row and in its name", async ({
		page,
	}) => {
		await expect(
			row(page, "Agent 1 · Stand-in session, needs you").locator(
				"[data-slot=row-state]",
			),
		).toHaveText("Needs you");
		await openShell(page, { width: 1360, height: 860, agent: "working" });
		await expect(
			row(page, "Agent 1 · Stand-in session, working"),
		).toBeVisible();
		await openShell(page, { width: 1360, height: 860, agent: "idle" });
		await expect(row(page, "Agent 1 · Stand-in session")).toBeVisible();
	});
});

test.describe("head and foot", () => {
	test("New session and Settings do what they say, and stay in place while the lists scroll", async ({
		page,
	}) => {
		const places = async () => [
			await box(row(page, "New session")),
			await box(row(page, "Settings")),
			await box(row(page, "Theme")),
		];
		const before = await places();
		await sidebar(page)
			.locator("[data-region-body]")
			.evaluate((el) => el.scrollTo(0, 200));
		await settle(page);
		expect(await places()).toEqual(before);
		await row(page, "New session").click();
		expect(await trace(page, "standInAction")).toBe("new session");
		await row(page, "Settings").click();
		expect(await trace(page, "standInAction")).toBe("settings");
	});

	test("a command's key shows while it is pointed at, and is told to a screen reader always", async ({
		page,
	}) => {
		const search = row(page, "Search");
		await expect(search).toHaveAttribute(
			"aria-keyshortcuts",
			/^(Meta|Control)\+K$/,
		);
		await expect(search.locator("kbd")).toHaveCSS("opacity", "0");
		await search.hover();
		await expect(search.locator("kbd")).toHaveCSS("opacity", "1");
	});

	test("Theme offers the system's, light and dark, marks the one that is set, and keeps it", async ({
		page,
	}) => {
		const theme = () =>
			page.evaluate(() => document.documentElement.dataset.theme);
		await row(page, "Theme").click();
		await expect(page.getByRole("menuitemradio")).toHaveText([
			"System",
			"Light",
			"Dark",
		]);
		await page.getByRole("menuitemradio", { name: "Light" }).click();
		expect(await theme()).toBe("light");
		await row(page, "Theme").click();
		await expect(
			page.getByRole("menuitemradio", { name: "Light" }),
		).toHaveAttribute("aria-checked", "true");
		await page.getByRole("menuitemradio", { name: "Dark" }).click();
		expect(await theme()).toBe("dark");
		await expect(row(page, "Theme")).toBeFocused();
	});
});

test("in the slide-over the same sidebar is a sheet: opening a resource closes it, and the theme does not", async ({
	page,
}) => {
	await openShell(page, { width: 1000, height: 760 });
	await page.keyboard.press(`${MOD}+B`);
	await row(page, "Theme").click();
	await page.getByRole("menuitemradio", { name: "Light" }).click();
	await expect(sidebar(page)).toBeVisible();
	await row(page, "Resource 2, 26 nt").click();
	await expect(sidebar(page)).toBeHidden();
	expect(await trace(page, "opened")).toBe("Resource 2");
});
