import { expect, type Page, test } from "@playwright/test";
import { fixtureOptions, installFixture } from "../src/fixture/runtime";

// The theme (docs/design/design-system.md, section 5.1): the `data-theme` attribute is set before the first paint,
// follows the preference and the system, and changes without a reload. `public/theme-init.js` sets it before the
// application loads and `src/design-system/theme.ts` keeps it afterwards; both must choose the same theme.

const KEY = "isd-theme";
type Theme = "dark" | "light";

/** What both scripts must choose. Until B03 an unset preference is dark, not the system's theme. */
function expected(stored: string | null, system: Theme): Theme {
	if (stored === "dark" || stored === "light") return stored;
	return stored === "system" ? system : "dark";
}

/** Store a preference for the origin, then load the page. */
async function load(
	page: Page,
	stored: string | null,
	system: Theme,
	hash = "projects",
) {
	await page.emulateMedia({ colorScheme: system });
	await page.goto("/");
	await page.evaluate(
		([key, value]) => {
			if (value === null) localStorage.removeItem(key);
			else localStorage.setItem(key, value);
		},
		[KEY, stored] as const,
	);
	await page.addInitScript(installFixture, fixtureOptions({ seed: "demo" }));
	await page.goto(`/#${hash}`);
	await page.reload();
}

const state = (page: Page) =>
	page.evaluate(() => ({
		theme: document.documentElement.getAttribute("data-theme"),
		meta: document
			.querySelector('meta[name="color-scheme"]')
			?.getAttribute("content"),
		scheme: getComputedStyle(document.documentElement).colorScheme,
		background: getComputedStyle(document.documentElement).backgroundColor,
	}));

const grounds = { dark: "rgb(17, 16, 19)", light: "rgb(245, 243, 240)" };

test("the script in the head and the application choose the same theme", async ({
	page,
}) => {
	const stored = [null, "dark", "light", "system", "unknown"];
	for (const system of ["dark", "light"] as const)
		for (const value of stored) {
			const want = expected(value, system);
			// First the page as the head's script leaves it: the application's scripts never run.
			await page.route("**/assets/*.js", (route) => route.abort());
			await page.emulateMedia({ colorScheme: system });
			await page.goto("/");
			await page.evaluate(
				([key, v]) =>
					v === null
						? localStorage.removeItem(key)
						: localStorage.setItem(key, v),
				[KEY, value] as const,
			);
			await page.reload();
			const early = await state(page);
			expect(early, `head script: stored ${value}, system ${system}`).toEqual({
				theme: want,
				meta: want,
				scheme: want,
				background: grounds[want],
			});
			// Then with the application running.
			await page.unroute("**/assets/*.js");
			await load(page, value, system);
			await expect(
				page.getByRole("navigation", { name: "Workspace navigation" }),
			).toBeVisible();
			expect(
				await state(page),
				`application: stored ${value}, system ${system}`,
			).toEqual({
				theme: want,
				meta: want,
				scheme: want,
				background: grounds[want],
			});
		}
});

test("following the system changes the theme without a reload", async ({
	page,
}) => {
	await load(page, "system", "dark");
	await expect(
		page.getByRole("navigation", { name: "Workspace navigation" }),
	).toBeVisible();
	await page.evaluate(() => {
		(window as unknown as { stays: boolean }).stays = true;
	});
	await page.emulateMedia({ colorScheme: "light" });
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	expect((await state(page)).background).toBe(grounds.light);
	await page.emulateMedia({ colorScheme: "dark" });
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	expect(
		await page.evaluate(() => (window as unknown as { stays?: boolean }).stays),
		"the page was not reloaded",
	).toBe(true);
});

test("a pinned theme ignores the system", async ({ page }) => {
	await load(page, "dark", "dark");
	await expect(
		page.getByRole("navigation", { name: "Workspace navigation" }),
	).toBeVisible();
	await page.emulateMedia({ colorScheme: "light" });
	await page.waitForTimeout(200);
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("a choice made in another window applies at once, without a reload", async ({
	page,
	context,
}) => {
	await load(page, "dark", "dark");
	await expect(
		page.getByRole("navigation", { name: "Workspace navigation" }),
	).toBeVisible();
	await page.evaluate(() => {
		(window as unknown as { stays: boolean }).stays = true;
	});
	const other = await context.newPage();
	await other.goto("/");
	await other.evaluate((key) => localStorage.setItem(key, "light"), KEY);
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	await other.evaluate((key) => localStorage.setItem(key, "dark"), KEY);
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	expect(
		await page.evaluate(() => (window as unknown as { stays?: boolean }).stays),
	).toBe(true);
});

test("what is drawn from tokens in script is drawn again when the theme changes", async ({
	page,
}) => {
	await page.emulateMedia({ colorScheme: "dark" });
	await page.addInitScript(installFixture, fixtureOptions({ seed: "demo" }));
	await page.goto("/#atlas");
	await expect(
		page.getByRole("combobox", { name: "Feature", exact: true }),
	).not.toHaveValue("");
	await page.getByLabel("Atlas RNA sequence").fill("ACGUACGUAC");
	await page.getByRole("button", { name: "Inspect feature" }).click();
	await expect(
		page.getByRole("heading", { name: "Concept evidence" }),
	).toBeVisible({ timeout: 20_000 });
	// The attention map is a canvas painted from the heat tokens; the first stop is its colour for a value of zero.
	const map = page.locator("canvas").first();
	await expect(map).toBeVisible();
	const corner = () =>
		map.evaluate((el) => {
			const canvas = el as HTMLCanvasElement;
			const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
			// The darkest cell of the map is the one nearest a value of zero; read them all and keep the lightest and
			// the darkest, which move apart in sign when the heat scale is drawn on the other theme.
			const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
			let sum = 0;
			for (let i = 0; i < data.length; i += 4)
				sum += data[i] + data[i + 1] + data[i + 2];
			return sum / (data.length / 4);
		});
	const dark = await corner();
	await page.evaluate((key) => {
		localStorage.setItem(key, "light");
		window.dispatchEvent(new StorageEvent("storage", { key }));
	}, KEY);
	await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
	await expect.poll(corner).not.toBeCloseTo(dark, 0);
});
