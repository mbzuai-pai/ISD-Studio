// A session gets a name of the person's own (`src/workspace/NameField.tsx`, docs/design/workspace-interaction.md, section 8): from its
// row in the sidebar, from its name over the panel and from the palette. The service is pretended (`src/workspace/dev/sessionsStandIn.ts`).
import { expect, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";
import { card, composer, field as message } from "./live-panel";
import {
	asked,
	comesBack,
	does,
	head,
	heard,
	holds,
	newSession,
	open,
	row,
	rows,
	say,
} from "./sessions-page";
import { MOD } from "./shell-page";

test.use({ baseURL: DEV });

const FOLD = /^Fold rna-7/;
const nameOf = (page: Page, agent = 2) =>
	page.getByRole("textbox", { name: `Name of Agent ${agent}` });
const selected = (page: Page) =>
	page.evaluate(() => {
		const { value, selectionStart, selectionEnd, scrollLeft } =
			document.activeElement as HTMLInputElement;
		return {
			starts: value.slice(selectionStart ?? 0, selectionEnd ?? 0).slice(0, 10),
			isWhole: selectionEnd === value.length,
			scrollLeft,
		};
	});
/** What was asked of the service: the session and its name. */
const named = async (page: Page) =>
	((await asked(page, "renameSession")) as unknown as string[][]).map(
		([, id, name]) => [id, name],
	);
const alert = (page: Page) => page.getByRole("alert");
const notices = (page: Page) => page.locator("[data-sonner-toast]");
/** What was asked of the session in the panel, by kind. */
const didThere = (page: Page, route: string) =>
	page.evaluate(
		(route) =>
			(window.shellDev?.sessions.services.get("session-2")?.asked ?? []).filter(
				(one) => one.route === route,
			).length,
		route,
	);
/** The one of three days ago, in the panel. */
async function opens(page: Page, options: Parameters<typeof open>[1] = {}) {
	await open(page, { has: 3, ...options });
	await row(page, FOLD).click();
	await expect(head(page)).toContainText("Agent 2 · Fold rna-7");
	// The panel has read it, and with that the list.
	await expect
		.poll(async () => (await asked(page, "listSessions")).length)
		.toBe(2);
}

/** Every way to the field, and what has the person when the name is kept. */
const WAYS = {
	"from the menu of its row": {
		goes: async (page: Page) => {
			await row(page, FOLD).hover();
			await page.getByRole("button", { name: /^Actions for Fold/ }).click();
			await page.getByRole("menuitem", { name: "Rename" }).click();
		},
		back: (page: Page) => row(page, "Folding at 25 °C"),
	},
	"with the right button on its row": {
		goes: async (page: Page) => {
			await row(page, FOLD).click({ button: "right" });
			await page.getByRole("menuitem", { name: "Rename" }).click();
		},
		back: (page: Page) => row(page, "Folding at 25 °C"),
	},
	"with F2 on its row": {
		goes: async (page: Page) => {
			await row(page, FOLD).focus();
			await page.keyboard.press("F2");
		},
		back: (page: Page) => row(page, "Folding at 25 °C"),
	},
	"from the menu over the panel": {
		goes: async (page: Page) => {
			await head(page).click();
			await page.getByRole("menuitem", { name: "Rename" }).click();
		},
		back: head,
	},
	"with F2 on its name over the panel": {
		goes: async (page: Page) => {
			await head(page).focus();
			await page.keyboard.press("F2");
		},
		back: head,
	},
	"with F2 in the menu over the panel, which shows the key": {
		goes: async (page: Page) => {
			await head(page).click();
			await expect(page.getByRole("menuitemradio").first()).toBeVisible();
			await page.keyboard.press("F2");
		},
		back: head,
	},
	"with F2 in the menu of its row": {
		goes: async (page: Page) => {
			await row(page, FOLD).click({ button: "right" });
			await expect(
				page.getByRole("menuitem", { name: "Rename" }),
			).toBeVisible();
			await page.keyboard.press("F2");
		},
		back: (page: Page) => row(page, "Folding at 25 °C"),
	},
	"with F2 from the message box": {
		goes: async (page: Page) => {
			await message(page).focus();
			await page.keyboard.press("F2");
		},
		back: message,
	},
	"from the palette": {
		goes: async (page: Page) => {
			await message(page).focus();
			await page.keyboard.press(`${MOD}+k`);
			await page.keyboard.type("rename");
			await page.keyboard.press("Enter");
		},
		back: message,
	},
} as const;

test.describe("a session gets a name of the person's own", () => {
	for (const [way, { goes, back }] of Object.entries(WAYS))
		test(`${way}, and it is called that everywhere`, async ({ page }) => {
			await opens(page);
			await goes(page);
			await expect(nameOf(page)).toBeFocused();
			// The old one goes with the first letter, and is seen from its first word on.
			await expect
				.poll(() => selected(page))
				.toEqual({ starts: "Fold rna-7", isWhole: true, scrollLeft: 0 });
			await page.keyboard.type("  Folding at 25 °C ");
			await page.keyboard.press("Enter");
			await expect(back(page)).toBeFocused();
			await expect(nameOf(page)).toHaveCount(0);
			await expect(row(page, "Folding at 25 °C")).toBeVisible();
			await expect(head(page)).toHaveText("Agent 2 · Folding at 25 °C");
			expect(await named(page)).toEqual([["session-2", "Folding at 25 °C"]]);
			await page.keyboard.press(`${MOD}+k`);
			await page.keyboard.type("folding at");
			const found = page.getByRole("option", { name: /^Folding at 25 °C/ });
			await expect(found).toBeVisible();
			// And it is found by what it was called before, which stands beside its name.
			await page.keyboard.press(`${MOD}+a`);
			await page.keyboard.type("compare the two");
			await expect(found).toContainText("Fold rna-7 at 25 °C and compare");
		});

	// A menu gives the focus on a task after it has gone. The frame looks for a lost focus 60 ms after that, and on a slow
	// machine it comes first: it puts the focus on the whole region, where the person never was.
	for (const [way, { goes, back }] of Object.entries(WAYS).filter(([way]) =>
		way.includes("menu"),
	))
		test(`${way}, where the menu is late, the person is not left on the region`, async ({
			page,
		}) => {
			await opens(page);
			await page.evaluate(() => {
				const soon = window.setTimeout.bind(window);
				window.setTimeout = ((does: () => void, ms?: number) =>
					soon(does, ms || 300)) as typeof window.setTimeout;
				const seen: string[] = [];
				(window as unknown as { seen: string[] }).seen = seen;
				document.addEventListener("focusin", ({ target }) => {
					const region = (target as HTMLElement).dataset.region;
					if (region) seen.push(region);
				});
			});
			await goes(page);
			await expect(nameOf(page)).toBeFocused();
			// It is what this is about: the frame was first.
			expect(
				await page.evaluate(
					() => (window as unknown as { seen: string[] }).seen,
				),
			).toHaveLength(1);
			await page.keyboard.type("Folding at 25 °C");
			await page.keyboard.press("Enter");
			await expect(back(page)).toBeFocused();
		});

	test("and whoever clicked beside everything on the canvas is there again", async ({
		page,
	}) => {
		await opens(page);
		const canvas = page.locator("[data-region=canvas]");
		const { x, y, width, height } = (await canvas.boundingBox()) ?? {
			x: 0,
			y: 0,
			width: 0,
			height: 0,
		};
		for (const key of ["Enter", "Escape"]) {
			await page.mouse.click(x + width / 2, y + height - 20);
			await expect(message(page)).not.toBeFocused();
			await page.keyboard.press(`${MOD}+k`);
			await page.keyboard.type("rename");
			await page.keyboard.press("Enter");
			await expect(nameOf(page)).toBeFocused();
			await page.keyboard.press(key);
			await expect(nameOf(page)).toHaveCount(0);
			await expect(canvas).toBeFocused();
		}
	});

	test("which another than the one in the panel can get too", async ({
		page,
	}) => {
		await opens(page);
		await row(page, /^Is this stem/).focus();
		await page.keyboard.press("F2");
		await expect(nameOf(page, 1)).toBeFocused();
		await page.keyboard.type("The stem");
		await page.keyboard.press("Enter");
		await expect(row(page, "The stem")).toBeFocused();
		await expect(head(page)).toContainText("Agent 2 · Fold rna-7");
		expect(await named(page)).toEqual([["session-1", "The stem"]]);
	});

	test("by going on to something else, and the person stays there", async ({
		page,
	}) => {
		await opens(page);
		for (const [goes, name] of [
			[WAYS["with F2 on its row"].goes, "One"],
			[WAYS["with F2 on its name over the panel"].goes, "Two"],
		] as const) {
			if (name === "One") await goes(page);
			else {
				await head(page).focus();
				await page.keyboard.press("F2");
			}
			await page.keyboard.type(name);
			await message(page).click();
			await expect(row(page, name)).toBeVisible();
			await expect(nameOf(page)).toHaveCount(0);
			await expect(message(page)).toBeFocused();
		}
		expect(await named(page)).toEqual([
			["session-2", "One"],
			["session-2", "Two"],
		]);
	});

	test("not by going to another window, where a word of it may be fetched", async ({
		page,
	}) => {
		await opens(page);
		await WAYS["with F2 on its row"].goes(page);
		await page.keyboard.type("Folding of ");
		// What a browser tells when its window goes to the back: the field has the focus still.
		await nameOf(page).evaluate((el) =>
			el.dispatchEvent(new FocusEvent("focusout", { bubbles: true })),
		);
		await comesBack(page);
		await page.keyboard.type("rna-7");
		await expect(nameOf(page)).toHaveValue("Folding of rna-7");
		expect(await named(page)).toEqual([]);
	});

	test("also when its place goes: another session comes into the panel, or the sidebar closes", async ({
		page,
	}) => {
		await opens(page);
		await head(page).focus();
		await page.keyboard.press("F2");
		await page.keyboard.type("Over the panel");
		await page.keyboard.press(`${MOD}+n`);
		await expect(row(page, "Over the panel")).toBeVisible();
		await expect(head(page)).toHaveText("New session");
		await expect(message(page)).toBeFocused();
		// And the one that comes next is not being named, also while that name is still being saved.
		await row(page, /^Is this stem/).click();
		await expect(head(page)).toContainText("Agent 1 · Is this stem");
		await head(page).focus();
		await page.keyboard.press("F2");
		await page.keyboard.type("The stem");
		const naming = await holds(page, "renameSession");
		await row(page, "Over the panel").click();
		await naming.isAsked();
		await expect(head(page)).toHaveText("Agent 2 · Over the panel");
		await naming.goesOn();
		await expect(row(page, "The stem")).toBeVisible();
		await expect(head(page)).toHaveText("Agent 2 · Over the panel");
		await row(page, "Over the panel").focus();
		await page.keyboard.press("F2");
		await page.keyboard.type("In the sidebar");
		await page.keyboard.press(`${MOD}+b`);
		await expect(nameOf(page)).toBeHidden();
		await page.keyboard.press(`${MOD}+b`);
		await expect(row(page, "In the sidebar")).toBeVisible();
	});

	test("while the list changes its order under the person's hands", async ({
		page,
	}) => {
		await opens(page);
		await say(page, "Work on it");
		await row(page, /^Is this stem/).focus();
		await page.keyboard.press("F2");
		await page.keyboard.type("The st");
		// It is the last one, and becomes the first.
		await does(page, (sessions) => {
			void sessions.routes.sendMessage("session-1", {
				message_id: "other-window",
				text: "And now?",
			});
		});
		await comesBack(page);
		await expect(rows(page).first().locator("input")).toHaveCount(1);
		await page.keyboard.type("em");
		await expect(nameOf(page, 1)).toHaveValue("The stem");
		expect(await named(page)).toEqual([]);
		await page.keyboard.press("Enter");
		await expect(row(page, /^The stem/)).toBeFocused();
	});

	test("of 80 characters at the most, and who writes on is told", async ({
		page,
	}) => {
		await opens(page);
		for (const goes of [
			WAYS["with F2 on its row"].goes,
			WAYS["with F2 on its name over the panel"].goes,
		]) {
			await goes(page);
			const most = page.getByText("A name has at most 80 characters.");
			await expect(most).toHaveCount(0);
			await page.keyboard.type("a".repeat(79));
			await expect(most).toHaveCount(0);
			await page.keyboard.type("aaa");
			await expect(nameOf(page)).toHaveValue("a".repeat(80));
			await expect(most).toBeVisible();
			await page.keyboard.press("Backspace");
			await expect(most).toHaveCount(0);
			await page.keyboard.press("Escape");
		}
	});

	test("but not with F2 in the canvas, which has a use of its own for it", async ({
		page,
	}) => {
		await opens(page);
		const tool = page.getByRole("button", { name: "Stand-in tool" });
		await tool.focus();
		await page.keyboard.press("F2");
		await page.keyboard.press("F2");
		// A field would go again once the person has left it.
		expect(await page.locator("[data-slot=name-field]").count()).toBe(0);
		await expect(tool).toBeFocused();
	});

	test("nor with F2 and another key, or where something else has used it", async ({
		page,
	}) => {
		await opens(page);
		await message(page).focus();
		for (const key of ["Shift", "Alt", "Control", "Meta"])
			await page.keyboard.press(`${key}+F2`);
		await message(page).evaluate((el) =>
			el.addEventListener("keydown", (event) => event.preventDefault(), {
				once: true,
			}),
		);
		await page.keyboard.press("F2");
		expect(await page.locator("[data-slot=name-field]").count()).toBe(0);
		await page.keyboard.press("F2");
		await expect(nameOf(page)).toBeFocused();
	});

	test("and the field does not come back by itself once its place has gone", async ({
		page,
	}) => {
		await opens(page);
		const goneFor = (isGone: boolean) =>
			page.evaluate((isGone) => {
				const { routes } = window.shellDev?.sessions ?? {};
				if (!routes) throw new Error("no service is pretended here");
				const all = routes.listSessions;
				if (isGone)
					Object.assign(routes, {
						all,
						listSessions: async (project: number) =>
							(await all(project)).filter(
								({ session_id }) => session_id !== "session-2",
							),
					});
				else
					Object.assign(routes, {
						listSessions: (routes as unknown as { all: typeof all }).all,
					});
				window.dispatchEvent(new Event("focus"));
			}, isGone);
		await message(page).focus();
		await page.keyboard.press("F2");
		await expect(nameOf(page)).toBeFocused();
		await goneFor(true);
		await expect(nameOf(page)).toHaveCount(0);
		await message(page).focus();
		await page.keyboard.type("Please ");
		await goneFor(false);
		await expect(row(page, FOLD)).toBeVisible();
		await page.keyboard.type("go on");
		await expect(message(page)).toHaveText("Please go on");
		expect(await page.locator("[data-slot=name-field]").count()).toBe(0);
		expect(await named(page)).toEqual([]);
	});

	test("not of spaces alone: what it is called then is seen", async ({
		page,
	}) => {
		await opens(page);
		await WAYS["with F2 on its row"].goes(page);
		await page.keyboard.press("Space");
		await expect(nameOf(page)).toHaveValue("");
		await expect(nameOf(page)).toHaveAttribute(
			"placeholder",
			/^Fold rna-7 at 25 °C/,
		);
		await page.keyboard.type(" Folding at 25");
		await expect(nameOf(page)).toHaveValue("Folding at 25");
		await page.keyboard.press("Enter");
		await expect(row(page, "Folding at 25")).toBeFocused();
	});

	test("and a look into the palette leads back to where the name is", async ({
		page,
	}) => {
		await opens(page);
		for (const [name, way, back] of [
			["One", "with F2 on its row", row(page, "One")],
			["Two", "with F2 on its name over the panel", message(page)],
		] as const) {
			await WAYS[way].goes(page);
			await page.keyboard.type(name);
			await page.keyboard.press(`${MOD}+k`);
			await expect(page.getByRole("combobox")).toBeFocused();
			await expect
				.poll(async () => (await named(page)).at(-1))
				.toEqual(["session-2", name]);
			await page.keyboard.press("Escape");
			await expect(back).toBeFocused();
		}
	});

	test("and the row whose menu is open is marked, under the pointer or not", async ({
		page,
	}) => {
		await opens(page);
		// By its mark: while a menu is open, nothing behind it has a role.
		const other = page
			.locator("[data-slot=sidebar-row]")
			.filter({ hasText: "Why did job 14 fail?" });
		const tone = () =>
			other.evaluate((el) => getComputedStyle(el).backgroundColor);
		await message(page).hover();
		const plain = await tone();
		for (const opensMenu of [
			() => other.getByRole("button").first().click({ button: "right" }),
			() => other.getByRole("button", { name: /^Actions/ }).click(),
		]) {
			await opensMenu();
			await expect(page.getByRole("menu")).toBeVisible();
			await page.mouse.move(5, 500);
			await expect.poll(tone).not.toBe(plain);
			await page.keyboard.press("Escape");
			await expect.poll(tone).toBe(plain);
		}
	});

	test("in the middle of a message, and the person writes on where they were", async ({
		page,
	}) => {
		await opens(page);
		await page.keyboard.type("one three");
		for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
		await page.keyboard.press("F2");
		await expect(nameOf(page)).toBeFocused();
		await page.keyboard.type("Folding at 25 °C");
		await page.keyboard.press("Enter");
		await expect(message(page)).toBeFocused();
		await page.keyboard.type("two ");
		await expect(message(page)).toHaveText("one two three");
		// Nothing of the name was said to the agent.
		expect(await heard(page, "session-2")).toHaveLength(1);
	});

	for (const [on, what, how] of [
		["the answer to a request", "Allow once", "replyToRequest"],
		["Stop", "Stop", "interruptSession"],
	] as const)
		test(`from ${on}, which another Enter does not press`, async ({ page }) => {
			await opens(page);
			await say(page, "Run touch one.txt");
			const button = (on === "Stop" ? composer(page) : card(page)).getByRole(
				"button",
				{ name: what, exact: true },
			);
			await expect(button).toBeVisible();
			const naming = await holds(page, "renameSession");
			await button.focus();
			await page.keyboard.press("F2");
			await page.keyboard.type("Folding");
			await page.keyboard.press("Enter");
			await naming.isAsked();
			await naming.goesOn();
			await expect(head(page)).toBeFocused();
			await page.keyboard.press("Enter");
			await page.keyboard.press("Space");
			await expect(head(page)).toBeFocused();
			await expect(head(page)).toHaveAttribute("aria-expanded", "false");
			expect(await didThere(page, how)).toBe(0);
			// Escape is no key that presses something, and leads back to it.
			await button.focus();
			await page.keyboard.press("F2");
			await page.keyboard.press("Escape");
			await expect(button).toBeFocused();
			expect(await didThere(page, how)).toBe(0);
		});

	test("from the reason for a denial, which another Enter does not send", async ({
		page,
	}) => {
		await opens(page);
		await say(page, "Run touch one.txt");
		await card(page).getByRole("button", { name: "Deny…" }).click();
		const reason = card(page).getByRole("textbox");
		await reason.fill("Because it");
		const naming = await holds(page, "renameSession");
		await page.keyboard.press("F2");
		await page.keyboard.type("Folding");
		await page.keyboard.press("Enter");
		await naming.isAsked();
		await naming.goesOn();
		await expect(reason).toBeFocused();
		await page.keyboard.press("Enter");
		// What is written is written at once, spaces too.
		await page.keyboard.type(" is late");
		await expect(reason).toHaveValue("Because it is late");
		expect(await didThere(page, "replyToRequest")).toBe(0);
		// After that Enter sends it.
		await expect(async () => {
			await page.keyboard.press("Enter");
			expect(await didThere(page, "replyToRequest")).toBe(1);
		}).toPass();
	});

	test("from a request that is over by then, and the person goes on at the name", async ({
		page,
	}) => {
		await opens(page);
		await say(page, "Run touch one.txt");
		const allow = card(page).getByRole("button", { name: "Allow once" });
		await allow.focus();
		await page.keyboard.press("F2");
		await expect(nameOf(page)).toBeFocused();
		await does(page, (sessions) => sessions.of("session-2").restart());
		await expect(allow).toHaveCount(0);
		await expect(nameOf(page)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(head(page)).toBeFocused();
	});

	test("and another Enter on its row does not open the session", async ({
		page,
	}) => {
		await opens(page);
		await row(page, /^Is this stem/).focus();
		await page.keyboard.press("F2");
		await page.keyboard.type("The stem");
		await page.keyboard.press("Enter");
		await expect(row(page, "The stem")).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(row(page, "The stem")).toBeFocused();
		await expect(head(page)).toContainText("Agent 2");
	});

	test("with an input method, whose Enter and Escape are its own", async ({
		page,
	}) => {
		await opens(page);
		await WAYS["with F2 on its row"].goes(page);
		await page.keyboard.type("折叠");
		for (const [key, isComposing, keyCode] of [
			["Enter", true, 13],
			["Escape", true, 27],
			// WebKit tells of the Enter that ends it when it has ended.
			["Enter", false, 229],
		] as const)
			await nameOf(page).evaluate(
				(el, [key, isComposing, keyCode]) =>
					el.dispatchEvent(
						new KeyboardEvent("keydown", {
							key,
							isComposing,
							keyCode,
							bubbles: true,
							cancelable: true,
						}),
					),
				[key, isComposing, keyCode] as const,
			);
		await expect(nameOf(page)).toBeFocused();
		await expect(nameOf(page)).toHaveValue("折叠");
		expect(await named(page)).toEqual([]);
	});

	test("which a list that was read before does not take back", async ({
		page,
	}) => {
		await opens(page);
		// The next list is read now, and arrives when `arrives` is called.
		const late = await page.evaluateHandle(() => {
			const { routes } = window.shellDev?.sessions ?? {};
			if (!routes) throw new Error("no service is pretended here");
			const { listSessions } = routes;
			const list = { isRead: false, arrives: () => {} };
			Object.assign(routes, {
				listSessions: async (project: number) => {
					Object.assign(routes, { listSessions });
					const before = await listSessions(project);
					const waits = new Promise<void>((go) => {
						list.arrives = go;
					});
					list.isRead = true;
					await waits;
					return before;
				},
			});
			return list;
		});
		await comesBack(page);
		await expect.poll(() => late.evaluate(({ isRead }) => isRead)).toBe(true);
		await WAYS["with F2 on its row"].goes(page);
		await page.keyboard.type("Folding at 25 °C");
		await page.keyboard.press("Enter");
		await expect(row(page, "Folding at 25 °C")).toBeFocused();
		await late.evaluate(async ({ arrives }) => {
			arrives();
			// It has been drawn by then, if it is.
			for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
		});
		await expect(rows(page).nth(1)).toHaveText(/^Folding at 25 °C/);
	});
});

test("the name that was kept is there also where the list cannot be read after it", async ({
	page,
}) => {
	await opens(page);
	await WAYS["with F2 on its row"].goes(page);
	await does(page, (sessions) => sessions.breaks("listSessions"));
	await page.keyboard.type("Folding at 25 °C");
	await page.keyboard.press("Enter");
	await expect(row(page, "Folding at 25 °C")).toBeFocused();
	await expect(
		page.getByText(
			"The sessions could not be read. The service did not answer.",
		),
	).toBeVisible();
	await expect(row(page, "Folding at 25 °C")).toBeVisible();
});

test.describe("its name stays as it was", () => {
	for (const way of [
		"with F2 on its row",
		"with F2 on its name over the panel",
	] as const)
		test(`with Escape, ${way}`, async ({ page }) => {
			await opens(page);
			await WAYS[way].goes(page);
			await page.keyboard.type("Something");
			await page.keyboard.press("Escape");
			await expect(nameOf(page)).toHaveCount(0);
			await expect(
				way === "with F2 on its row" ? row(page, FOLD) : head(page),
			).toBeFocused();
			await expect(row(page, FOLD)).toBeVisible();
			expect(await named(page)).toEqual([]);
		});

	test("where nothing was changed, and nobody is asked", async ({ page }) => {
		await opens(page);
		await WAYS["with F2 on its row"].goes(page);
		await page.keyboard.press("Enter");
		await expect(row(page, FOLD)).toBeFocused();
		await WAYS["with F2 on its row"].goes(page);
		// It is called by its first message already.
		await page.keyboard.press("Backspace");
		await page.keyboard.press("Enter");
		await expect(row(page, FOLD)).toBeFocused();
		expect(await named(page)).toEqual([]);
	});

	test("and Escape in the slide-over leaves the sidebar open", async ({
		page,
	}) => {
		await open(page, { has: 3, width: 960, height: 800 });
		await page
			.getByRole("button", { name: "Sidebar", exact: true })
			.first()
			.click();
		await row(page, FOLD).focus();
		await page.keyboard.press("F2");
		await expect(nameOf(page)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(row(page, FOLD)).toBeFocused();
		await page.keyboard.press("Escape");
		await expect(rows(page).first()).toBeHidden();
	});
});

test("an empty field takes the name back, and says before what the session is called then", async ({
	page,
}) => {
	await opens(page);
	const { goes } = WAYS["with F2 on its name over the panel"];
	await goes(page);
	await page.keyboard.type("Folding at 25 °C");
	await page.keyboard.press("Enter");
	await expect(head(page)).toBeFocused();
	await page.keyboard.press("F2");
	await page.keyboard.press("Backspace");
	await expect(nameOf(page)).toHaveAttribute("placeholder", FOLD);
	await page.keyboard.press("Enter");
	await expect(head(page)).toContainText("Agent 2 · Fold rna-7");
	await expect(row(page, FOLD)).toBeVisible();
	// Also of one that was not opened in this window.
	await row(page, /^Is this stem/).focus();
	await page.keyboard.press("F2");
	await page.keyboard.type("The stem");
	await page.keyboard.press("Enter");
	await expect(row(page, "The stem")).toBeFocused();
	await page.keyboard.press("F2");
	await page.keyboard.press("Backspace");
	await expect(nameOf(page, 1)).toHaveAttribute(
		"placeholder",
		"Is this stem conserved?",
	);
	await page.keyboard.press("Enter");
	await expect(row(page, /^Is this stem conserved/)).toBeFocused();
});

const unsaved = (page: Page) =>
	page.locator("[data-slot=unsaved-name]").filter({ visible: true });

test.describe("a name that is not kept", () => {
	for (const way of [
		"with F2 on its row",
		"with F2 on its name over the panel",
	] as const) {
		test(`is there still, with the reason, and Enter tries again, ${way}`, async ({
			page,
		}) => {
			await opens(page);
			await WAYS[way].goes(page);
			await does(page, (sessions) => sessions.breaks("renameSession"));
			await page.keyboard.type("Folding at 25 °C");
			await page.keyboard.press("Enter");
			await expect(alert(page)).toHaveText(
				"Not saved. The service did not answer. Enter tries again, Esc leaves the name as it was.",
			);
			await expect(nameOf(page)).toBeFocused();
			await expect(nameOf(page)).toHaveValue("Folding at 25 °C");
			await expect(nameOf(page)).toHaveAccessibleDescription(/^Not saved\./);
			await page.keyboard.press("Enter");
			await expect(nameOf(page)).toHaveCount(0);
			await expect(alert(page)).toHaveCount(0);
			await expect(row(page, "Folding at 25 °C")).toBeVisible();
			await expect(unsaved(page)).toHaveCount(0);
		});

		test(`is told over the panel where the person has gone on, ${way}`, async ({
			page,
		}) => {
			await opens(page);
			await WAYS[way].goes(page);
			await does(page, (sessions) => {
				sessions.breaks("renameSession");
				sessions.breaks("renameSession");
			});
			await page.keyboard.type("Folding at 25 °C");
			// The panel goes on to another session, and the field over it goes.
			await row(page, /^Is this stem/).click();
			await expect(head(page)).toContainText("Agent 1 · Is this stem");
			const line = unsaved(page);
			await expect(line).toHaveCount(1);
			await expect(line).toContainText(
				"“Fold rna-7 at 25 °C and compare the two…” was not renamed to “Folding at 25 °C”. The service did not answer.",
			);
			await expect(nameOf(page)).toHaveCount(0);
			await expect(message(page)).toBeFocused();
			await line.getByRole("button", { name: "Try again" }).click();
			await expect.poll(async () => (await named(page)).length).toBe(2);
			await expect(line).toBeVisible();
			await line.getByRole("button", { name: "Try again" }).click();
			await expect(line).toHaveCount(0);
			await expect(message(page)).toBeFocused();
			await expect(row(page, "Folding at 25 °C")).toBeVisible();
			expect(await named(page)).toEqual(
				Array(3).fill(["session-2", "Folding at 25 °C"]),
			);
		});
	}

	for (const way of [
		"with F2 on its row",
		"with F2 on its name over the panel",
	] as const)
		test(`is no such name where only the answer was lost, ${way}`, async ({
			page,
		}) => {
			await opens(page);
			await WAYS[way].goes(page);
			await does(page, (sessions) =>
				sessions.breaks("renameSession", undefined, true),
			);
			// Two spaces, and a sign that shows nothing.
			await page.keyboard.insertText("Fold\u200bing  at 25 °C");
			await page.keyboard.press("Enter");
			await expect(nameOf(page)).toHaveCount(0);
			await expect(row(page, "Folding at 25 °C")).toBeVisible();
			// And where the name was taken back.
			await WAYS["with F2 on its name over the panel"].goes(page);
			await does(page, (sessions) =>
				sessions.breaks("renameSession", undefined, true),
			);
			await page.keyboard.press("Backspace");
			await page.keyboard.press("Enter");
			await expect(row(page, FOLD)).toBeVisible();
			await expect(nameOf(page)).toHaveCount(0);
			expect(await unsaved(page).count()).toBe(0);
			expect(await named(page)).toHaveLength(2);
		});

	test("is not called unsaved where nobody can tell, and is found out later", async ({
		page,
	}) => {
		await opens(page);
		await WAYS["with F2 on its row"].goes(page);
		const nobodyTells = () =>
			does(page, (sessions) => {
				sessions.breaks("renameSession", undefined, true);
				sessions.breaks("listSessions");
			});
		await nobodyTells();
		await page.keyboard.type("Folding");
		await page.keyboard.press("Enter");
		await expect(alert(page)).toHaveText(
			"It may not be saved. The service did not answer. Enter tries again, Esc closes the field.",
		);
		await nobodyTells();
		await message(page).click();
		await expect(unsaved(page)).toContainText(
			"may not have been renamed to “Folding”. The service did not answer.",
		);
		await comesBack(page);
		await expect(row(page, "Folding")).toBeVisible();
		await expect(unsaved(page)).toHaveCount(0);
	});

	for (const [where, hides] of [
		[
			"the list is folded",
			async (page: Page) => {
				await page
					.getByRole("button", { name: "Sessions", exact: true })
					.click();
				await expect(rows(page).first()).toBeHidden();
			},
		],
		[
			"the list has been scrolled",
			async (page: Page) => {
				await page.keyboard.press("Tab");
			},
		],
	] as const)
		test(`is told in a notice where ${where} and the panel is not shown`, async ({
			page,
		}) => {
			await opens(page, { height: 500 });
			await page.keyboard.press(`${MOD}+Shift+A`);
			await expect(message(page)).toBeHidden();
			await page.evaluate(async () => {
				const service = window.shellDev?.sessions;
				for (let i = 0; i < 25; i++)
					await service?.has(`Older ${i}`, 9e8 + i * 1e6, ["Older"]);
			});
			await comesBack(page);
			const last = row(page, "Older 24");
			await last.focus();
			await page.keyboard.press("F2");
			await does(page, (sessions) => sessions.breaks("renameSession"));
			await page.keyboard.type("Folding");
			await hides(page);
			const notice = notices(page).filter({
				hasText: "“Older 24” was not renamed to “Folding”.",
			});
			await notice.getByRole("button", { name: "Show" }).click();
			await expect(unsaved(page).first()).toBeInViewport();
			await expect(message(page)).toBeFocused();
		});

	test("is told where neither the list nor the panel is in view, and Show leads to it", async ({
		page,
	}) => {
		await opens(page);
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(message(page)).toBeHidden();
		await WAYS["with F2 on its row"].goes(page);
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Folding");
		await page.keyboard.press(`${MOD}+b`);
		await expect(unsaved(page)).toHaveCount(0);
		const notice = page
			.locator("[data-sonner-toast]")
			.filter({ hasText: "was not renamed to “Folding”." });
		await notice.getByRole("button", { name: "Show" }).click();
		await expect(unsaved(page)).toBeVisible();
		await expect(message(page)).toBeFocused();
	});

	test("is told in a notice of its own, also right after another one", async ({
		page,
	}) => {
		await opens(page);
		await page.keyboard.press(`${MOD}+Shift+A`);
		for (const name of ["First", "Second"]) {
			await WAYS["with F2 on its row"].goes(page);
			await does(page, (sessions) => sessions.breaks("renameSession"));
			await page.keyboard.type(name);
			await page.keyboard.press(`${MOD}+b`);
			await expect(
				notices(page).filter({ hasText: `was not renamed to “${name}”.` }),
			).toHaveCount(1);
			if (name === "First") await page.keyboard.press(`${MOD}+b`);
		}
		// Longer than the notice before takes to go.
		await page.waitForTimeout(700);
		await expect(notices(page)).toHaveCount(1);
		await expect(notices(page)).toContainText("was not renamed to “Second”.");
	});

	test("is not told of in a notice any more once it has that name", async ({
		page,
	}) => {
		await opens(page);
		await page.keyboard.press(`${MOD}+Shift+A`);
		await WAYS["with F2 on its row"].goes(page);
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Folding");
		await page.keyboard.press(`${MOD}+b`);
		const notice = notices(page).filter({ hasText: "was not renamed" });
		await expect(notice).toHaveCount(1);
		await does(page, (sessions) => {
			void sessions.routes.renameSession(1, "session-2", "Folding");
		});
		await comesBack(page);
		// Sooner than it goes by itself, after ten seconds.
		await expect(notice).toHaveCount(0, { timeout: 4000 });
	});

	test("and is in view is not told a second time", async ({ page }) => {
		await opens(page);
		await WAYS["with F2 on its row"].goes(page);
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Folding");
		await page.keyboard.press(`${MOD}+b`);
		await expect(unsaved(page)).toBeVisible();
		await unsaved(page).getByRole("button", { name: "Leave it" }).click();
		await expect(unsaved(page)).toHaveCount(0);
		// It would be there still, and go by itself.
		expect(await page.locator("[data-sonner-toast]").count()).toBe(0);
	});

	test("can be left as it was, also where the name was to be taken back", async ({
		page,
	}) => {
		await opens(page);
		await WAYS["with F2 on its row"].goes(page);
		await page.keyboard.type("Folding");
		await page.keyboard.press("Enter");
		await expect(row(page, "Folding")).toBeFocused();
		await page.keyboard.press("F2");
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.press("Backspace");
		await message(page).click();
		await expect(unsaved(page)).toContainText(
			"“Folding” still has its name. The service did not answer.",
		);
		await unsaved(page).getByRole("button", { name: "Leave it" }).focus();
		await page.keyboard.press("Enter");
		await expect(unsaved(page)).toHaveCount(0);
		await expect(message(page)).toBeFocused();
		await expect(row(page, "Folding")).toBeVisible();
	});

	test("is told in the list while the panel is not shown", async ({ page }) => {
		await opens(page);
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(message(page)).toBeHidden();
		await WAYS["with F2 on its row"].goes(page);
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Folding");
		await row(page, /^Why did job/).focus();
		await expect(unsaved(page)).toBeVisible();
		await expect(unsaved(page)).toHaveCount(1);
		// It is in view, and no notice says it a second time.
		await page.waitForTimeout(300);
		expect(await notices(page).count()).toBe(0);
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(message(page)).toBeVisible();
		await expect(unsaved(page)).toHaveCount(1);
		await expect(unsaved(page)).toBeVisible();
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(message(page)).toBeHidden();
		await unsaved(page).getByRole("button", { name: "Leave it" }).click();
		await expect(unsaved(page)).toHaveCount(0);
		await expect(row(page, "Why did job 14 fail?")).toBeFocused();
	});

	test("is tried again once for two presses, and is not left meanwhile", async ({
		page,
	}) => {
		await opens(page);
		await WAYS["with F2 on its row"].goes(page);
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Folding");
		await message(page).click();
		await expect(unsaved(page)).toHaveCount(1);
		const naming = await holds(page, "renameSession");
		const again = unsaved(page).getByRole("button", { name: /^Try/ });
		await again.click();
		await naming.isAsked();
		await expect(again).toHaveText("Trying…");
		// A press all the same: Playwright waits for a button that can be used.
		await again.click({ force: true });
		const leave = unsaved(page).getByRole("button", { name: "Leave it" });
		await expect(leave).toHaveAttribute("aria-disabled", "true");
		await leave.click({ force: true });
		await expect(unsaved(page)).toHaveCount(1);
		await naming.isAsked();
		await naming.goesOn();
		await expect(unsaved(page)).toHaveCount(0);
		await expect(row(page, "Folding")).toBeVisible();
		expect(await named(page)).toHaveLength(2);
	});

	test("goes where another window has given it, and says so where the session has gone", async ({
		page,
	}) => {
		await opens(page);
		const isNotKept = async () => {
			await row(page, FOLD).focus();
			await page.keyboard.press("F2");
			await does(page, (sessions) => sessions.breaks("renameSession"));
			await page.keyboard.type("Mine");
			await message(page).click();
			await expect(unsaved(page)).toContainText("was not renamed to “Mine”");
		};
		await isNotKept();
		await does(page, (sessions) => {
			void sessions.routes.renameSession(1, "session-2", "Theirs");
		});
		await comesBack(page);
		await expect(row(page, "Theirs")).toBeVisible();
		await expect(unsaved(page)).toHaveCount(1);
		await does(page, (sessions) => {
			void sessions.routes.renameSession(1, "session-2", "Mine");
		});
		await comesBack(page);
		await expect(row(page, "Mine")).toBeVisible();
		await expect(unsaved(page)).toHaveCount(0);
		await does(page, (sessions) => {
			void sessions.routes.renameSession(1, "session-2", "");
		});
		await comesBack(page);
		await isNotKept();
		await does(page, (sessions) => sessions.remove("session-2"));
		await comesBack(page);
		await expect(unsaved(page)).toContainText(
			"is not in this project any more, so it was not renamed.",
		);
		await expect(
			unsaved(page).getByRole("button", { name: "Try again" }),
		).toHaveCount(0);
	});

	test("does not move what the person presses to go on away from under the press", async ({
		page,
	}) => {
		await opens(page);
		await row(page, FOLD).focus();
		await page.keyboard.press("F2");
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Folding");
		await page.keyboard.press("Enter");
		await expect(alert(page)).toBeVisible();
		const below = await rows(page).last().boundingBox();
		if (!below) throw new Error("no row below");
		await page.mouse.move(below.x + 60, below.y + below.height / 2);
		await page.mouse.down();
		await expect(nameOf(page)).not.toBeFocused();
		// No hand is still, and this is longer than the service takes.
		await page.mouse.move(below.x + 62, below.y + below.height / 2);
		await page.waitForTimeout(200);
		expect(await rows(page).last().boundingBox()).toEqual(below);
		await page.mouse.up();
		await expect(head(page)).toContainText("Agent 1 · Is this stem");
		await expect(row(page, "Folding")).toBeVisible();
		expect(await named(page)).toHaveLength(2);
	});

	test("is saved also where the system keeps the end of a press for itself", async ({
		page,
	}) => {
		await opens(page);
		// Before the field listens. The pointer does not move after it either.
		await page.evaluate(() =>
			window.addEventListener(
				"pointerup",
				(event) => event.stopImmediatePropagation(),
				true,
			),
		);
		await WAYS["with F2 from the message box"].goes(page);
		await page.keyboard.type("Folding");
		await message(page).click();
		await page.keyboard.type("Go on");
		await page.keyboard.press("Enter");
		await expect(row(page, "Folding")).toBeVisible();
		await expect(nameOf(page)).toHaveCount(0);
		await expect.poll(() => heard(page, "session-2")).toHaveLength(2);
		// The same with a press in the field itself, for the menu that pastes.
		for (const button of ["right", "left"] as const) {
			await head(page).focus();
			await page.keyboard.press("F2");
			await page.keyboard.type(`Folding ${button}`);
			await nameOf(page).click({ button });
			await page.evaluate(() =>
				document
					.querySelector<HTMLElement>("[data-slot=message-field]")
					?.focus(),
			);
			if (button === "left") await page.mouse.move(5, 5);
			await expect(row(page, `Folding ${button}`)).toBeVisible();
			await expect(message(page)).toBeFocused();
		}
	});

	test("is not told of once the person has given it another one", async ({
		page,
	}) => {
		await opens(page);
		const naming = await holds(page, "renameSession");
		await WAYS["with F2 on its name over the panel"].goes(page);
		await page.keyboard.type("One");
		await page.keyboard.press(`${MOD}+n`);
		await naming.isAsked();
		await row(page, FOLD).focus();
		await expect(nameOf(page)).toHaveCount(0);
		await page.keyboard.press("F2");
		await page.keyboard.type("Two");
		await page.keyboard.press("Enter");
		await naming.isAsked(2);
		// The first one fails, after the second one was given.
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await naming.goesOn();
		await expect(row(page, "Two")).toBeVisible();
		await expect(nameOf(page)).toHaveCount(0);
		expect(await unsaved(page).count()).toBe(0);
		// And a line about one goes when the next one is given.
		await page.keyboard.press("F2");
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Three");
		await message(page).click();
		await expect(unsaved(page)).toHaveCount(1);
		await row(page, "Two").focus();
		await page.keyboard.press("F2");
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Four");
		await page.keyboard.press("Enter");
		await expect(alert(page)).toBeVisible();
		await expect(unsaved(page)).toHaveCount(0);
	});

	test("and is kept later does not open the panel, nor take the person anywhere", async ({
		page,
	}) => {
		await opens(page);
		await page.keyboard.press(`${MOD}+Shift+A`);
		await expect(message(page)).toBeHidden();
		await WAYS["with F2 on its row"].goes(page);
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Folding");
		await row(page, /^Why did job/).focus();
		await expect(unsaved(page)).toBeVisible();
		await row(page, FOLD).focus();
		await page.keyboard.press("F2");
		await page.keyboard.type("Folding");
		await page.locator('[data-region="canvas"]').click();
		await expect(unsaved(page)).toHaveCount(0);
		await expect(row(page, "Folding")).toBeVisible();
		await page.waitForTimeout(100);
		await expect(message(page)).toBeHidden();
	});

	test("and is kept after all takes nobody away from where they are", async ({
		page,
	}) => {
		await opens(page);
		await WAYS["with F2 on its row"].goes(page);
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Mine");
		await message(page).click();
		await expect(unsaved(page)).toHaveCount(1);
		// On nothing that has the keyboard.
		await page.getByText("Viewer row 3", { exact: true }).click();
		await expect(message(page)).not.toBeFocused();
		await does(page, (sessions) => {
			void sessions.routes.renameSession(1, "session-2", "Mine");
		});
		await comesBack(page);
		await expect(unsaved(page)).toHaveCount(0);
		await expect(row(page, "Mine")).toBeVisible();
		await page.waitForTimeout(100);
		await expect(message(page)).not.toBeFocused();
		// Nor does the panel open where it was closed while Studio tries again.
		await row(page, "Mine").focus();
		await page.keyboard.press("F2");
		await does(page, (sessions) => sessions.breaks("renameSession"));
		await page.keyboard.type("Yours");
		await message(page).click();
		await expect(unsaved(page)).toHaveCount(1);
		const naming = await holds(page, "renameSession");
		// In WebKit a press on a button does not give it the focus, and the person is nowhere then.
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		await unsaved(page)
			.getByRole("button", { name: "Try again" })
			.dispatchEvent("click");
		await naming.isAsked();
		await page
			.getByRole("button", { name: "Agent panel", exact: true })
			.dispatchEvent("click");
		await expect(message(page)).toBeHidden();
		await page.evaluate(() =>
			(document.activeElement as HTMLElement | null)?.blur(),
		);
		await naming.goesOn();
		await expect(row(page, "Yours")).toBeVisible();
		await page.waitForTimeout(100);
		await expect(message(page)).toBeHidden();
	});

	test("yet is waited for, and cannot be changed meanwhile", async ({
		page,
	}) => {
		await opens(page);
		const naming = await holds(page, "renameSession");
		await WAYS["with F2 on its row"].goes(page);
		await page.keyboard.type("Folding at 25 °C");
		await page.keyboard.press("Enter");
		await naming.isAsked();
		await expect(
			page.getByRole("status").filter({ hasText: "Saving…" }),
		).toBeVisible();
		await page.keyboard.type("!");
		await page.keyboard.press("Escape");
		await page.keyboard.press("Enter");
		await expect(nameOf(page)).toHaveValue("Folding at 25 °C");
		await naming.isAsked();
		await naming.goesOn();
		await expect(row(page, "Folding at 25 °C")).toBeFocused();
	});

	test("because the session has left the project is said, for its row has gone", async ({
		page,
	}) => {
		await opens(page);
		await row(page, /^Is this stem/).focus();
		await page.keyboard.press("F2");
		await page.keyboard.type("The stem");
		await does(page, (sessions) => sessions.remove("session-1"));
		await page.keyboard.press("Enter");
		await expect(rows(page)).toHaveCount(2);
		await expect(unsaved(page)).toContainText(
			"“Is this stem conserved?” is not in this project any more, so it was not renamed.",
		);
		await unsaved(page).getByRole("button", { name: "OK" }).click();
		await expect(unsaved(page)).toHaveCount(0);
	});

	for (const way of [
		"with F2 on its row",
		"with F2 on its name over the panel",
	] as const) {
		test(`because the session has gone while it is written is said too, ${way}`, async ({
			page,
		}) => {
			await opens(page);
			await WAYS[way].goes(page);
			await page.keyboard.type("Folding");
			await does(page, (sessions) => sessions.remove("session-2"));
			await comesBack(page);
			await expect(nameOf(page)).toHaveCount(0);
			await expect(unsaved(page)).toContainText(
				"is not in this project any more, so it was not renamed.",
			);
			expect(await named(page)).toEqual([["session-2", "Folding"]]);
		});
	}
});

test.describe("while a name is being saved", () => {
	test("F2 is for the next one, of which nothing goes to the agent", async ({
		page,
	}) => {
		await opens(page);
		const naming = await holds(page, "renameSession");
		await message(page).focus();
		await page.keyboard.press("F2");
		await page.keyboard.type("First");
		await message(page).click();
		await naming.isAsked();
		await page.keyboard.press("F2");
		await expect(nameOf(page)).toBeFocused();
		// It begins with the one that is on its way.
		await expect(nameOf(page)).toHaveValue("First");
		await page.keyboard.type("Second");
		// The key is no use in the field itself, and takes nothing away.
		await page.keyboard.press("F2");
		await expect(nameOf(page)).toHaveValue("Second");
		await page.keyboard.press("Enter");
		await naming.isAsked(2);
		await naming.goesOn();
		await expect(row(page, "Second")).toBeVisible();
		await expect(message(page)).toBeFocused();
		await expect(message(page)).toHaveText("");
		expect(await heard(page, "session-2")).toHaveLength(1);
		expect(await named(page)).toEqual([
			["session-2", "First"],
			["session-2", "Second"],
		]);
	});

	test("it can be taken back already", async ({ page }) => {
		await opens(page);
		const naming = await holds(page, "renameSession");
		await WAYS["with F2 from the message box"].goes(page);
		await page.keyboard.type("First");
		await message(page).click();
		await naming.isAsked();
		await page.keyboard.press("F2");
		await expect(nameOf(page)).toHaveValue("First");
		await page.keyboard.press("Backspace");
		await page.keyboard.press("Enter");
		await naming.isAsked(2);
		await naming.goesOn();
		await expect(row(page, FOLD)).toBeVisible();
		expect(await named(page)).toEqual([
			["session-2", "First"],
			["session-2", ""],
		]);
	});

	test("and is kept late, what was said of the next one stays", async ({
		page,
	}) => {
		await opens(page);
		const naming = await holds(page, "renameSession");
		await WAYS["with F2 from the message box"].goes(page);
		await page.keyboard.type("First");
		await message(page).click();
		await naming.isAsked();
		await page.keyboard.press("F2");
		await page.keyboard.type("Second");
		// The one that is asked for last comes back first, and is not kept.
		await page.evaluate(() => {
			const { sessions } = window.shellDev ?? {};
			if (!sessions) throw new Error("no service is pretended here");
			const routes = sessions.routes as { renameSession: unknown };
			const waits = routes.renameSession;
			routes.renameSession = async () => {
				routes.renameSession = waits;
				throw Object.assign(new Error("full"), {
					status: 409,
					detail: "The disk is full",
				});
			};
		});
		await message(page).click();
		await expect(unsaved(page)).toContainText("was not renamed to “Second”");
		await naming.goesOn();
		await expect(row(page, "First")).toBeVisible();
		await expect(unsaved(page)).toContainText("was not renamed to “Second”");
	});
});

test("one that has not begun has no name yet, and the menu says when", async ({
	page,
}) => {
	await open(page, { has: 1 });
	await newSession(page);
	await head(page).click();
	const item = page.getByRole("menuitem", { name: /^Rename( |$)/ });
	await expect(item).toHaveAttribute("aria-disabled", "true");
	await expect(item).toContainText("Once its first message is sent");
	await page.keyboard.press("Escape");
	// The menu gives the focus back a moment after it has closed.
	await expect(head(page)).toBeFocused();
	// Whoever presses its key is told, for a name that they type then goes into the message.
	await message(page).focus();
	await page.keyboard.press("F2");
	await page.keyboard.press("F2");
	await expect(notices(page)).toHaveText(
		"This session can be renamed once its first message is sent",
	);
	await expect(message(page)).toBeFocused();
	await message(page).fill("Compare the two");
	await row(page, /^Is this stem/).click();
	// It is in the list with its words, and has no menu there.
	await expect(row(page, /not sent/)).toBeVisible();
	await expect(
		page.getByRole("button", { name: /^Actions for Is this/ }),
	).toHaveCount(1);
	await expect(
		page.getByRole("button", { name: /^Actions for (Agent|Compare)/ }),
	).toHaveCount(0);
});

test("one that is not in the list yet cannot be renamed, and nobody says that it has gone", async ({
	page,
}) => {
	await open(page);
	const list = await holds(page, "listSessions");
	await say(page, "Compare the two");
	await list.isAsked();
	const item = page.getByRole("menuitem", { name: /^Rename( |$)/ });
	await head(page).click();
	await expect(item).toContainText("Once the sessions have been read");
	await page.keyboard.press("Escape");
	await does(page, (sessions) => sessions.breaks("listSessions"));
	await list.goesOn();
	await expect(page.getByText("The sessions could not be read.")).toBeVisible();
	await head(page).click();
	await expect(item).toContainText("The sessions could not be read");
	await page.keyboard.press("Escape");
	await expect(head(page)).toBeFocused();
	await page.keyboard.press("F2");
	await expect(notices(page)).toHaveText(
		"This session cannot be renamed now: the sessions could not be read",
	);
	await comesBack(page);
	// Its row was there before the list was.
	await expect(page.getByText("The sessions could not be read.")).toHaveCount(
		0,
	);
	await page.keyboard.press("F2");
	await expect(
		nameOf(page, 1).or(page.getByRole("textbox", { name: "Name of Agent" })),
	).toBeFocused();
});
