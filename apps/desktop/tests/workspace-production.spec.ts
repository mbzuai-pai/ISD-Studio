// Piece A of the workspace shell is a frame on a development page. Version 1's application is still the entry point, and what
// the frame and its stand-in views write is not in what ships.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { expect, test } from "@playwright/test";

const src = new URL("../src/", import.meta.url);
const files = (dir: URL): string[] =>
	readdirSync(dir).flatMap((name) => {
		const child = new URL(
			name + (statSync(new URL(name, dir)).isDirectory() ? "/" : ""),
			dir,
		);
		return statSync(child).isDirectory() ? files(child) : [child.pathname];
	});

test("no shipped screen imports the shell; only the development page in main.tsx does", () => {
	const users = files(src).filter((file) => {
		if (file.includes("/workspace/")) return false;
		return /workspace\/(Shell|dev\/)|ShellPage/.test(
			readFileSync(file, "utf8"),
		);
	});
	expect(users.map((u) => u.slice(u.indexOf("/src/")))).toEqual([
		"/src/main.tsx",
	]);
	const main = readFileSync(new URL("main.tsx", src), "utf8");
	// Under import.meta.env.DEV and a dynamic import, so that the production build drops both.
	expect(main).toMatch(/import\.meta\.env\.DEV && dev\.has\("shell"\)/);
	expect(main).toMatch(/await import\("\.\/workspace\/dev\/ShellPage"\)/);
});

test("the production bundle holds nothing of the frame or its stand-ins", () => {
	// `npm test` builds first.
	const dist = new URL("../dist/assets/", import.meta.url);
	const shipped = readdirSync(dist)
		.filter((name) => name.endsWith(".js"))
		.map((name) => readFileSync(new URL(name, dist), "utf8"))
		.join("\n");
	for (const text of [
		"Stand-in",
		"data-region-divider",
		"isd.layout.v2",
		"shellDev",
		"Canvas or agent",
	])
		expect(shipped.includes(text), text).toBe(false);
});

test("/?shell on the production build is still version 1's application", async ({
	page,
}) => {
	await page.goto("/?shell");
	await expect(page.locator("#root > *").first()).toBeVisible();
	await expect(page.locator("[data-shell]")).toHaveCount(0);
	await expect(page.getByText("Stand-in")).toHaveCount(0);
});
