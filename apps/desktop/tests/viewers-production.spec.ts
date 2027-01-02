// The viewers are a development page until the canvas shows them. No shipped screen imports them, and what they write is not in what
// ships.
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

test("no shipped screen imports a viewer; only the development pages in main.tsx do", () => {
	const users = files(src)
		.filter((file) => !file.includes("/src/viewers/"))
		.filter((file) =>
			/["'`][^"'`\n]*viewers\//.test(readFileSync(file, "utf8")),
		);
	expect(users.map((user) => user.slice(user.indexOf("/src/")))).toEqual([
		"/src/main.tsx",
	]);
	const main = readFileSync(new URL("main.tsx", src), "utf8");
	// Under import.meta.env.DEV and a dynamic import, so that the production build drops both.
	const pages = [
		"structure",
		"figure",
		"table",
		"text",
		"document",
		"array",
		"sequence",
	];
	for (const page of pages)
		expect(main).toMatch(
			new RegExp(
				`if \\(import\\.meta\\.env\\.DEV && dev\\.has\\("${page}"\\)\\) \\{\\s*const \\{ \\w+ \\} = await import\\(\\s*"\\./viewers/${page}/dev/\\w+"\\s*\\)`,
			),
		);
	expect(main.match(/viewers\//g)).toHaveLength(pages.length);
});

test("the production bundle holds nothing of the viewers", () => {
	// `npm test` builds first.
	const dist = new URL("../dist/assets/", import.meta.url);
	const shipped = readdirSync(dist)
		.filter((name) => name.endsWith(".js"))
		.map((name) => readFileSync(new URL(name, dist), "utf8"))
		.join("\n");
	const held = files(new URL("viewers/", src))
		.map((file) => readFileSync(file, "utf8"))
		.join("\n");
	for (const text of [
		"structure-drawing",
		"stem or loop",
		"RNA-001-open",
		"Hairpin loop",
		"Copy the area",
		"nothing is selected",
		"The rest of this line did not come",
		"too long to be shown as a page",
		"are the most at once",
		"Both strands",
		"Back to where you were",
	]) {
		expect(held.includes(text), `a viewer still says: ${text}`).toBe(true);
		expect(shipped.includes(text), text).toBe(false);
	}
});
