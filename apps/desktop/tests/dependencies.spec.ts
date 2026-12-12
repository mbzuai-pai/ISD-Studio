import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// The menus and the dialogs are one stack of layers only while the lock file holds one copy of the packages that keep that
// stack in module state. `@radix-ui/react-dropdown-menu` and `@radix-ui/react-context-menu` are pinned to 2.2.1 and 2.4.1,
// whose `react-menu` uses the versions of these internals that the dialog, the popover and the tooltip already have; a
// newer menu brings a second copy under itself, and then a menu item that opens a dialog leaves focus outside it and the page
// takes no clicks (docs/design/design-system.md, section 8: peeks, menus and sheets form one stack).

const lock = JSON.parse(
	readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"),
) as { packages: Record<string, { version: string }> };

const copiesOf = (name: string) =>
	Object.keys(lock.packages).filter(
		(key) =>
			key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`),
	);

test.describe("one copy of the layer and focus internals", () => {
	for (const name of [
		"@radix-ui/react-dismissable-layer",
		"@radix-ui/react-focus-scope",
		"@radix-ui/react-focus-guards",
	]) {
		test(`${name} appears once in the lock file`, () => {
			expect(copiesOf(name)).toHaveLength(1);
		});
	}

	test("the two menu packages are pinned exactly", () => {
		const pkg = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf8"),
		) as { dependencies: Record<string, string> };
		expect(pkg.dependencies["@radix-ui/react-dropdown-menu"]).toBe("2.2.1");
		expect(pkg.dependencies["@radix-ui/react-context-menu"]).toBe("2.4.1");
	});
});
