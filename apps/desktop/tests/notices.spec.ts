import { expect, type Page, test } from "@playwright/test";
import { installFixture } from "../src/fixture/runtime";

const label = "Licences and third-party notices";
// The desktop app's own error when the installation has no notices (src-tauri/src/main.rs).
const missing =
	"The licence and notice files are missing from this installation.";

/** Opens Projects on the fixture, counting open_notices calls and, if `error` is set, rejecting them with it. */
async function open(page: Page, error: string | null = null) {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.addInitScript(installFixture, {});
	await page.addInitScript((error) => {
		const w = window as unknown as {
			noticeCalls: number;
			__TAURI_INTERNALS__: {
				invoke: (command: string, args?: unknown) => Promise<unknown>;
			};
		};
		w.noticeCalls = 0;
		const bridge = w.__TAURI_INTERNALS__;
		const invoke = bridge.invoke.bind(bridge);
		bridge.invoke = (command, args) => {
			if (command !== "open_notices") return invoke(command, args);
			w.noticeCalls++;
			// Tauri rejects with the command's error string.
			return error === null ? invoke(command, args) : Promise.reject(error);
		};
	}, error);
	await page.goto("/#projects");
	await expect(page.getByLabel("New project name")).toBeVisible();
	return errors;
}

const calls = (page: Page) =>
	page.evaluate(
		() => (window as unknown as { noticeCalls: number }).noticeCalls,
	);

async function fromPalette(page: Page, query: string) {
	await page.keyboard.press("ControlOrMeta+k");
	const palette = page.getByRole("dialog", { name: "Search workspace" });
	await expect(palette).toBeVisible();
	await page.keyboard.type(query);
	const entry = palette.getByRole("option", { name: label });
	// Listed above the "Search Atlas features" catch-all, so ↵ opens it.
	await expect(entry).toHaveAttribute("aria-selected", "true");
	await page.keyboard.press("Enter");
	await expect(palette).toBeHidden();
}

test("the sidebar footer and the command palette open the notices once each", async ({
	page,
}) => {
	const errors = await open(page);
	const footer = page
		.getByRole("navigation", { name: "Workspace navigation" })
		.getByRole("button", { name: label });
	await expect(footer).toBeVisible();
	await footer.click();
	await expect.poll(() => calls(page)).toBe(1);

	// The entry answers to its name and to the words people search for.
	await fromPalette(page, "third party");
	await expect.poll(() => calls(page)).toBe(2);
	await fromPalette(page, "licenses");
	await expect.poll(() => calls(page)).toBe(3);
	// Only from the start of a word: "ion" (as in "attribution") is an Atlas search.
	await page.keyboard.press("ControlOrMeta+k");
	await page.keyboard.type("ion");
	await expect(
		page.getByRole("option", { name: /Search Atlas features/ }),
	).toHaveAttribute("aria-selected", "true");
	await expect(page.getByRole("option", { name: label })).toHaveCount(0);
	await page.keyboard.press("Escape");

	// A successful open says nothing: the notices appear in the system's viewer.
	await page.waitForTimeout(300);
	expect(await calls(page)).toBe(3);
	await expect(
		page.getByText(/Could not open|open in the desktop app/),
	).toHaveCount(0);
	expect(errors).toEqual([]);
});

test("notices that cannot be opened show the desktop app's error", async ({
	page,
}) => {
	const errors = await open(page, missing);
	await page
		.getByRole("navigation", { name: "Workspace navigation" })
		.getByRole("button", { name: label })
		.click();
	await expect(
		page.getByText("Could not open the licences and third-party notices"),
	).toBeVisible();
	await expect(page.getByText(missing)).toBeVisible();
	expect(await calls(page)).toBe(1);

	await fromPalette(page, "notices");
	await expect.poll(() => calls(page)).toBe(2);
	await expect(page.getByText(missing)).toHaveCount(2);
	expect(errors).toEqual([]);
});

test("outside the desktop app the notices entry says where they open", async ({
	page,
}) => {
	const errors: string[] = [];
	page.on("pageerror", (e) => errors.push(e.message));
	// No fixture: a plain browser, where the shell reports "Desktop app required".
	await page.goto("/#projects");
	await page
		.getByRole("navigation", { name: "Workspace navigation" })
		.getByRole("button", { name: label })
		.click();
	await expect(
		page.getByText(`${label} open in the desktop app`),
	).toBeVisible();
	await fromPalette(page, "licences");
	await expect(page.getByText(`${label} open in the desktop app`)).toHaveCount(
		2,
	);
	expect(errors).toEqual([]);
});
