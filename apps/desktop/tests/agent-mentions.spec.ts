// References in the message box: "@" (docs/design/workspace-interaction.md, section 2, rule 6). A list stands on the box while the caret
// stays in the text, a pick makes a reference and so does a whole name, and it lives and goes with
// its words.
import { expect, type Page, test } from "@playwright/test";
import { DEV, layoutKey, messageField, openShell, region } from "./shell-page";

test.use({ baseURL: DEV });

const WIDE = { width: 1360, height: 860 };
const open = (page: Page, more = {}) =>
	openShell(page, { ...WIDE, agent: "idle", ...more });
const list = (page: Page) => page.locator('[data-slot="mention-list"]');
const rows = (page: Page) => page.getByRole("option");
const chosen = (page: Page) =>
	page.locator('[role="option"][aria-selected="true"]');
/** The references in the text, as they are drawn under the letters. */
const marks = (page: Page) => page.locator('[data-slot="mention"]');
/** What looks like one and refers to nothing, and why. */
const left = (page: Page) => page.locator('[data-slot="mention-left"]:visible');
const why = (page: Page) => page.getByRole("tooltip");
const KEY = process.platform === "darwin" ? "⌥↓" : "Alt+↓";
/** The pointer goes to the beginning of a word that can go on in the next line. */
const goTo = async (page: Page, n: number) => {
	const { x, y } = await left(page)
		.nth(n)
		.evaluate((one) => one.getClientRects()[0].toJSON());
	await page.mouse.move(x + 20, y + 8);
	return { x: x + 20, y: y + 8 };
};
const paste = async (page: Page, text: string) => {
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.evaluate((text) => navigator.clipboard.writeText(text), text);
	await messageField(page).focus();
	await page.keyboard.press("ControlOrMeta+v");
};
const write = async (page: Page, text: string) => {
	await messageField(page).focus();
	await page.keyboard.type(text);
};
const listed = async (page: Page, ...names: string[]) => {
	await expect(rows(page)).toHaveText(names);
};

test("@ at the start of a word opens the list on the box, and what is typed narrows it", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is name@");
	await page.waitForTimeout(200);
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.type(" @");
	await expect(rows(page)).toHaveCount(6);
	// The sequences are too many to begin with, and nobody is to take these for all there is.
	await expect(list(page)).toContainText("Type to find the others.");
	const box = await page.locator('[data-slot="composer"]').boundingBox();
	const at = await list(page).boundingBox();
	expect(at?.width).toBeCloseTo(box?.width ?? 0, 0);
	expect((at?.y ?? 0) + (at?.height ?? 0)).toBeLessThanOrEqual(box?.y ?? 0);
	await page.keyboard.type("fig");
	await listed(page, "Figure-2", "Figure-1");
	// The caret has not left the text, and whoever listens hears the row that Enter takes.
	const field = messageField(page);
	await expect(field).toBeFocused();
	const id = await chosen(page).getAttribute("id");
	await expect(field).toHaveAttribute("aria-activedescendant", id ?? "none");
	await expect(chosen(page)).toHaveAccessibleName("Figure-2, Artifact");
	// A name that nothing has: the list goes without a word, and Enter sends.
	await page.keyboard.type("x");
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.press("Backspace");
	await listed(page, "Figure-2", "Figure-1");
});

for (const key of ["Enter", "Tab"])
	test(`${key} picks, and what it picked is a reference in the text and in the message`, async ({
		page,
	}) => {
		await open(page);
		await write(page, "Is @fig");
		await expect(rows(page)).toHaveCount(2);
		await page.keyboard.press("ArrowDown");
		await expect(chosen(page)).toHaveText("Figure-1");
		await page.keyboard.press(key);
		const field = messageField(page);
		await expect(field).toHaveValue("Is @Figure-1 ");
		await expect(field).toBeFocused();
		await expect(list(page)).toHaveCount(0);
		await expect(marks(page)).toHaveText(["@Figure-1"]);
		await page.keyboard.type("done?");
		await page.keyboard.press("Enter");
		const sent = page.locator('[data-slot="person-message"]').last();
		await expect(sent).toContainText("Figure-1");
		await expect(sent).not.toContainText("@");
		await expect(sent.locator('[data-slot="ref-chip"]').last()).toHaveText(
			"Figure-1",
		);
		await expect(field).toHaveValue("");
		await expect(marks(page)).toHaveCount(0);
	});

test("two records of one name are told apart in the list and in the text", async ({
	page,
}) => {
	await open(page);
	await write(page, "@rna-001");
	// Only there it is said what a record is in.
	await listed(page, "RNA-001riboswitch-set", "RNA-001tRNA-controls");
	await expect(chosen(page)).toHaveAccessibleName(
		"RNA-001, Record, riboswitch-set",
	);
	await rows(page).nth(1).click();
	await expect(messageField(page)).toHaveValue("@tRNA-controls/RNA-001 ");
	await expect(messageField(page)).toBeFocused();
	await page.keyboard.type("or @rna-012");
	await expect(rows(page)).toHaveCount(1);
	await page.keyboard.press("Enter");
	// One name, one record: nothing more is said.
	await expect(marks(page)).toHaveText(["@tRNA-controls/RNA-001", "@RNA-012"]);
});

test("the field in one row, under the canvas, has the same list and the same references", async ({
	page,
}) => {
	await open(page, { width: 640, height: 512 });
	const strip = page.locator('[data-slot="composer-one-row"]');
	await strip.getByRole("textbox").focus();
	await page.keyboard.type("Is @fig");
	await listed(page, "Figure-2", "Figure-1");
	const row = await strip.locator("[data-low]").boundingBox();
	const at = await list(page).boundingBox();
	expect((at?.y ?? 0) + (at?.height ?? 0)).toBeLessThanOrEqual(row?.y ?? 0);
	expect(at?.width).toBeCloseTo(row?.width ?? 0, 0);
	await page.keyboard.press("Enter");
	await expect(marks(page).filter({ visible: true })).toHaveText(["@Figure-2"]);
	// It is one message in both places.
	await page.setViewportSize(WIDE);
	await expect(strip).toBeHidden();
	await expect(marks(page).filter({ visible: true })).toHaveText(["@Figure-2"]);
});

test("a stretch of a record is a reference to that stretch", async ({
	page,
}) => {
	await open(page);
	await write(page, "@RNA-012:35-52");
	await listed(page, "RNA-012:35–52");
	await expect(chosen(page)).toHaveAccessibleName("RNA-012:35–52, Region");
	await page.keyboard.press("Enter");
	await expect(marks(page)).toHaveText(["@RNA-012:35–52"]);
	// One position is a stretch as well.
	await page.keyboard.type("or @rna-012:35");
	await listed(page, "RNA-012:35");
	await expect(marks(page)).toHaveText(["@RNA-012:35–52", "@rna-012:35"]);
	// Of one without an end the list shows what is missing. There is nothing to pick.
	await page.keyboard.type("-");
	await listed(page, "RNA-012:35–…");
	await expect(rows(page)).toHaveAttribute("aria-disabled", "true");
	await expect(chosen(page)).toHaveCount(0);
	await expect(spoken(page)).toHaveText("RNA-012:35–…");
	await expect(messageField(page)).not.toHaveAttribute("aria-activedescendant");
	await expect(marks(page)).toHaveCount(1);
	await page.keyboard.type("40");
	await listed(page, "RNA-012:35–40");
	await expect(marks(page)).toHaveCount(2);
	// Beyond its end there is nothing.
	await page.keyboard.type("0");
	await expect(list(page)).toHaveCount(0);
	await expect(marks(page)).toHaveCount(1);
	// And Enter sends, as it does wherever no row is chosen.
	await page.keyboard.press("Backspace");
	await page.keyboard.press("Backspace");
	await page.keyboard.press("Backspace");
	await listed(page, "RNA-012:35–…");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
});

test("a pick leaves alone what stands behind the caret", async ({ page }) => {
	await open(page);
	await write(page, "see now and then");
	for (let n = 0; n < 12; n++) await page.keyboard.press("ArrowLeft");
	await page.keyboard.type("@fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("see @Figure-2 now and then");
	// Also where it is the end of something that was picked.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("2 of them");
	await page.keyboard.press("Home");
	await page.keyboard.type("@fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("@Figure-2 2 of them");
});

test("a pick within a reference takes the place of all of it", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @RNA-012:35-52 long?");
	await expect(marks(page)).toHaveText(["@RNA-012:35-52"]);
	for (let n = 0; n < 12; n++) await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("Backspace");
	await expect(messageField(page)).toHaveValue("Is @RNA-01:35-52 long?");
	await expect(rows(page).first()).toHaveText("RNA-010");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @RNA-010 long?");
	await expect(marks(page)).toHaveText(["@RNA-010"]);
	// From its first letter on as well.
	await page.keyboard.press("Home");
	for (let n = 0; n < 5; n++) await page.keyboard.press("ArrowRight");
	await page.keyboard.press("Backspace");
	await expect(rows(page)).toHaveCount(6);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @Figure-2 long?");
});

test("a whole name that one thing has is a reference without a pick", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @RNA-002 longer than @RNA-001 or @rna-003");
	// Two have the other name: nothing is chosen for the person.
	await expect(marks(page)).toHaveText(["@RNA-002", "@rna-003"]);
	for (let n = 0; n < 9; n++) await page.keyboard.press("Backspace");
	await expect(marks(page)).toHaveText(["@RNA-002"]);
	await page.keyboard.type(" @tRNA-controls/RNA-001?");
	await expect(marks(page)).toHaveText(["@RNA-002", "@tRNA-controls/RNA-001"]);
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
	const sent = page.locator('[data-slot="person-message"]').last();
	await expect(sent).toContainText("than @RNA-001 or");
	// What was attached stands over the words, and is no part of them.
	await expect(sent.locator('[data-slot="ref-chip"]')).toHaveText([
		"RNA-001 Stem 3",
		"RNA-002",
		"tRNA-controls/RNA-001",
	]);
	const [over, first] = await sent
		.locator('[data-slot="ref-chip"]')
		.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().bottom));
	expect(over).toBeLessThan(first - 20);
});

test("a name with spaces is found and picked, and a sentence that goes on is left alone", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @clone 7 of");
	await listed(page, "Clone 7 of plate B");
	await page.keyboard.press("Enter");
	await expect(marks(page)).toHaveText(["@Clone 7 of plate B"]);
	await page.keyboard.type("like @fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.type(" ");
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.type("two?");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
});

test("a sign behind a pick takes the place of its space, and a double click takes the whole", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await page.keyboard.type(", or (@fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await page.keyboard.type(") - yes");
	await expect(messageField(page)).toHaveValue(
		"Is @Figure-2, or (@Figure-2) - yes",
	);
	await page.keyboard.type(" @fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await page.keyboard.type("，");
	await expect(messageField(page)).toHaveValue(/ @Figure-2，$/);
	for (let n = 0; n < 11; n++) await page.keyboard.press("Backspace");
	await expect(messageField(page)).toHaveValue(
		"Is @Figure-2, or (@Figure-2) - yes",
	);
	const mark = await marks(page).first().boundingBox();
	await page.mouse.dblclick((mark?.x ?? 0) + 40, (mark?.y ?? 0) + 8);
	await page.keyboard.type("@stem");
	await listed(page, "Stem-3");
	await page.keyboard.press("Tab");
	await expect(messageField(page)).toHaveValue(
		"Is @Stem-3, or (@Figure-2) - yes",
	);
});

test("Attach leads to the same list", async ({ page }) => {
	await open(page);
	await write(page, "Is this");
	const panel = region(page, "agent");
	await panel.getByRole("button", { name: "Attach", exact: true }).click();
	await page.getByRole("menuitem", { name: "From the project…" }).click();
	await expect(rows(page)).toHaveCount(6);
	await expect(messageField(page)).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is this @Figure-2 ");
	// Closed without a pick it leaves nothing behind, and what was selected stays.
	await page.keyboard.press("Shift+Home");
	await panel.getByRole("button", { name: "Attach", exact: true }).click();
	await page.getByRole("menuitem", { name: "From the project…" }).click();
	await expect(rows(page)).toHaveCount(6);
	await expect(messageField(page)).toHaveValue("Is this @Figure-2 @");
	await page.keyboard.press("Escape");
	await expect(list(page)).toHaveCount(0);
	await expect(messageField(page)).toHaveValue("Is this @Figure-2 ");
	// Also where the person goes away: and nothing is taken from where they go.
	const attach = async () => {
		await panel.getByRole("button", { name: "Attach", exact: true }).click();
		await page.getByRole("menuitem", { name: "From the project…" }).click();
		await expect(messageField(page)).toHaveValue("Is this @Figure-2 @");
		await expect(rows(page)).toHaveCount(6);
	};
	const other = page.getByLabel("Stand-in editor");
	await other.fill("abcdef");
	await attach();
	await other.focus();
	await expect(messageField(page)).toHaveValue("Is this @Figure-2 ");
	await expect(other).toHaveValue("abcdef");
	await attach();
	await page.keyboard.press("ArrowLeft");
	await expect(messageField(page)).toHaveValue("Is this @Figure-2 ");
	// An "@" that the person wrote is theirs, at the same place too.
	await attach();
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is this @Figure-2 @Figure-2 ");
	for (let n = 0; n < 10; n++) await page.keyboard.press("Backspace");
	await expect(messageField(page)).toHaveValue("Is this @Figure-2 ");
	await page.keyboard.press("End");
	await page.keyboard.type("@");
	await expect(rows(page)).toHaveCount(6);
	await page.keyboard.press("Escape");
	await expect(messageField(page)).toHaveValue("Is this @Figure-2 @");
});

test("the @ of Attach goes without a trace, and the caret stays where the person went", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	const attach = async () => {
		await region(page, "agent")
			.getByRole("button", { name: "Attach", exact: true })
			.click();
		await page.getByRole("menuitem", { name: "From the project…" }).click();
		await expect(rows(page)).toHaveCount(6);
	};
	await write(page, "Hello big world");
	await attach();
	await expect(field).toHaveValue("Hello big world @");
	await page.keyboard.press("Home");
	await page.keyboard.type("X");
	await expect(field).toHaveValue("XHello big world");
	await page.keyboard.press("End");
	await attach();
	await page.keyboard.press("Shift+ArrowLeft");
	await expect(field).toHaveValue("XHello big world");
	await attach();
	await page.keyboard.press("ControlOrMeta+a");
	await expect(field).toHaveValue("XHello big world");
	await page.keyboard.type("New one");
	await expect(field).toHaveValue("New one");
	// Behind it everything moves up, and the caret with it.
	for (let n = 0; n < 5; n++) await page.keyboard.press("ArrowLeft");
	await attach();
	await expect(field).toHaveValue("Ne @w one");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.type("!");
	await expect(field).toHaveValue("New! one");
	// With a letter behind it, it is the person's.
	await page.keyboard.press("End");
	await attach();
	await page.keyboard.type("fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Escape");
	await expect(field).toHaveValue("New! one @fig");
	// An undo has taken it back already: the sign that stands in its place then belongs to a reference.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("@Figure-2");
	await expect(marks(page)).toHaveCount(1);
	await page.keyboard.press("Home");
	await attach();
	await expect(field).toHaveValue("@@Figure-2");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(field).toHaveValue("@Figure-2");
	await expect(marks(page)).toHaveCount(1);
});

test("a name that is pasted behind an @ that looks already is looked for", async ({
	page,
}) => {
	await open(page);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.evaluate(() => navigator.clipboard.writeText("RNA-002"));
	await write(page, "Is @");
	await expect(rows(page)).toHaveCount(6);
	await page.keyboard.press("ControlOrMeta+v");
	await listed(page, "RNA-002");
	await page.keyboard.type(" ok");
	await expect(messageField(page)).toHaveValue("Is @RNA-002 ok");
	await expect(marks(page)).toHaveText(["@RNA-002"]);
	// Beside it, a paste looks for nothing.
	await page.keyboard.press("ControlOrMeta+v");
	await page.waitForTimeout(200);
	await expect(list(page)).toHaveCount(0);
});

test("a question that takes the box closes the list for good", async ({
	page,
}) => {
	for (const [writes, stays] of [
		["Hi @", "Hi @"],
		["Hi @fig", "Hi @fig"],
		[undefined, "Hi"],
	] as const) {
		await openShell(page, {
			...WIDE,
			agent: "needs-you",
			requests: "then-question",
		});
		await write(page, writes ?? "Hi");
		if (!writes) {
			await region(page, "agent")
				.getByRole("button", { name: "Attach", exact: true })
				.click();
			await page.getByRole("menuitem", { name: "From the project…" }).click();
		}
		await expect(list(page)).toBeVisible();
		await page.evaluate(() => window.shellDev?.withdraw());
		await expect(list(page)).toHaveCount(0);
		await expect(messageField(page)).toHaveValue(stays);
		await page.getByLabel("Stand-in editor").focus();
		await page.evaluate(() => window.shellDev?.end("failed"));
		await page.waitForTimeout(400);
		await expect(list(page)).toHaveCount(0);
		await expect(messageField(page)).toHaveValue(stays);
	}
});

test("a reference is there as long as its words are, and an undo brings it back", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await expect(marks(page)).toHaveCount(1);
	// The space behind it goes: that looks for nothing, and Enter would send.
	await page.keyboard.press("Backspace");
	await expect(marks(page)).toHaveCount(1);
	await page.waitForTimeout(200);
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.press("Backspace");
	await expect(messageField(page)).toHaveValue("Is @Figure-");
	await expect(rows(page)).toHaveCount(2);
	await expect(marks(page)).toHaveCount(0);
	await page.keyboard.press("Escape");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(messageField(page)).toHaveValue(/^Is @Figure-2 ?$/);
	await expect(marks(page)).toHaveText(["@Figure-2"]);
	// An undo looks for nothing.
	await page.waitForTimeout(200);
	await expect(list(page)).toHaveCount(0);
});

test("Escape leaves what is typed as text, and closes nothing else", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Escape");
	await expect(list(page)).toHaveCount(0);
	await expect(messageField(page)).toBeFocused();
	// It does not come back over the same word.
	await page.keyboard.type("u");
	await page.waitForTimeout(200);
	await expect(list(page)).toHaveCount(0);
	await expect(marks(page)).toHaveCount(0);
	await page.keyboard.type(" @fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Escape");
	await page.keyboard.press("Enter");
	await expect(
		page.locator('[data-slot="person-message"]').last(),
	).toContainText("Is @figu @fig");
});

test("a name that is pasted is a reference like one that is typed, and opens nothing", async ({
	page,
}) => {
	await open(page);
	const text =
		"Is @Figure-2 of @Clone 7 of plate B, or @RNA-003:35-52?\n比较@RNA-004的结构 by me@site.org";
	await paste(page, text);
	await expect(messageField(page)).toHaveValue(text);
	await expect(marks(page)).toHaveText([
		"@Figure-2",
		"@Clone 7 of plate B",
		"@RNA-003:35-52",
		"@RNA-004",
	]);
	await expect(list(page)).toHaveCount(0);
	await expect(left(page)).toHaveCount(0);
	await page.keyboard.press("Enter");
	await expect(
		page
			.locator('[data-slot="person-message"]')
			.last()
			.locator('[data-slot="ref-chip"]'),
	).toHaveText([
		// The selection, over the words.
		"RNA-001 Stem 3",
		"Figure-2",
		"Clone 7 of plate B",
		"RNA-003:35–52",
		"RNA-004",
	]);
});

test("a name that nothing has gets its sign as soon as nothing can make it one", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @Fig");
	await expect(rows(page)).toHaveCount(2);
	await expect(left(page)).toHaveCount(0);
	// "@Figre" could be anything, and with a number behind it is a name.
	await page.keyboard.type("re");
	await expect(list(page)).toHaveCount(0);
	await expect(left(page)).toHaveCount(0);
	await page.keyboard.type("-2");
	await expect(left(page)).toHaveText(["@Figre-2"]);
	// Whoever writes is told nothing beside it, and whoever listens hears it.
	const said = "“Figre-2” refers to nothing here";
	await expect(why(page)).toHaveCount(0);
	await expect(page.getByText(said, { exact: true })).toHaveAttribute(
		"aria-live",
		"polite",
	);
	await page.keyboard.type(" the newest?");
	await expect(left(page)).toHaveText(["@Figre-2"]);
	await expect(marks(page)).toHaveCount(0);
	// The caret comes to it, and goes on.
	for (let n = 0; n < 11; n++) await page.keyboard.press("ArrowLeft");
	await page.waitForTimeout(150);
	await expect(why(page)).toHaveCount(0);
	for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowLeft");
	await expect(why(page)).toHaveText(said);
	await page.keyboard.press("Escape");
	await expect(why(page)).toHaveCount(0);
	await expect(messageField(page)).toBeFocused();
	// Mended, it is a reference, and the sign is gone.
	await page.keyboard.press("ArrowLeft");
	await page.keyboard.type("u");
	await expect(messageField(page)).toHaveValue("Is @Figure-2 the newest?");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
	await expect(list(page)).toHaveCount(0);
	await expect(left(page)).toHaveCount(0);
});

test("the sign says why where the pointer rests on it, and stops no message", async ({
	page,
}) => {
	await open(page);
	await write(
		page,
		"@RNA-001 or @RNA-012:60-90 or @RNA-012:80 or @RNA-01 or @RNA-012:35- or @Clone 7 of it or @RNA-012:52-35 or @RNA-012:0 or @Figure-2:7",
	);
	await expect(left(page)).toHaveText([
		"@RNA-001",
		"@RNA-012:60-90",
		"@RNA-012:80",
		"@RNA-01",
		"@RNA-012:35-",
		"@Clone 7 of",
		"@RNA-012:52-35",
		"@RNA-012:0",
		"@Figure-2:7",
	]);
	for (const [n, words] of [
		`2 things here are called “RNA-001”${KEY}`,
		"“RNA-012” ends before 90",
		"“RNA-012” ends before 80",
		`“RNA-01” refers to nothing here${KEY}`,
		"“RNA-012:35-” has no end yet",
		`“Clone 7 of” refers to nothing here${KEY}`,
		"“RNA-012:52-35” ends before it begins",
		"“RNA-012” begins at 1",
		"“Figure-2” has no positions",
	].entries()) {
		await goTo(page, n);
		await expect(why(page)).toHaveText(words);
	}
	// Whoever writes on is not kept from what they write.
	await goTo(page, 0);
	await expect(why(page)).toContainText("RNA-001");
	await page.keyboard.type(" or");
	await expect(why(page)).toHaveCount(0);
	await goTo(page, 1);
	await expect(why(page)).toHaveCount(1);
	await page.mouse.move(10, 10);
	await expect(why(page)).toHaveCount(0);
	await page.keyboard.press("Enter");
	const sent = page.locator('[data-slot="person-message"]').last();
	await expect(sent).toContainText("@RNA-001 or @RNA-012:60-90 or");
	await expect(messageField(page)).toHaveValue("");
	await expect(left(page)).toHaveCount(0);
});

test("in a box that scrolls the sign lies under its word, however the text came there", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	await field.focus();
	const off = () =>
		field.evaluate((el) => {
			const copy = el.parentElement?.querySelector("[aria-hidden]");
			return [el.scrollTop > 0, (copy?.scrollTop ?? -1) - el.scrollTop];
		});
	for (let n = 0; n < 9; n++) {
		await page.keyboard.type(`line ${n}`);
		await page.keyboard.press("Shift+Enter");
	}
	await page.keyboard.type("see @RNA-0451 ok");
	await expect(left(page)).toHaveCount(1);
	await page.waitForTimeout(200);
	expect(await off()).toEqual([true, 0]);
	await page.keyboard.press("ControlOrMeta+a");
	await paste(page, `${"a line\n".repeat(20)}see @RNA-0452 and @RNA-013`);
	await expect(left(page)).toHaveText(["@RNA-0452"]);
	await page.waitForTimeout(200);
	expect(await off()).toEqual([true, 0]);
	const [sign, box] = await Promise.all([
		left(page).boundingBox(),
		field.boundingBox(),
	]);
	const end = (one: typeof box) => (one?.y ?? 0) + (one?.height ?? 0);
	expect(end(sign)).toBeLessThanOrEqual(end(box) - 1);
});

test("whoever listens hears of each sign once, and never that a wrong stretch is right", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	const heard = await spoken(page).evaluateHandle((region) => {
		const heard: string[] = [];
		new MutationObserver(() => {
			const said = region.textContent ?? "";
			if (said !== heard.at(-1)) heard.push(said);
		}).observe(region, { childList: true, characterData: true, subtree: true });
		return heard;
	});
	// What the list says while it is there is not of the signs: "Looking…", "RNA-012:35–…".
	const all = async () =>
		(await heard.jsonValue()).filter((one) => one && !/pick from|…$/.test(one));
	await write(page, "Is @RNA-012:35-520 like");
	const end = "“RNA-012” ends before 520";
	await expect(spoken(page)).toHaveText(end);
	expect(await all()).not.toContain("@RNA-012");
	// One that goes on after a slip hears of it too, and not of every letter.
	const slip = "“RNA-04567” refers to nothing here";
	await page.keyboard.type(" @RNA-04567 or");
	await expect.poll(all).toEqual([end, slip]);
	// A name is told where the answer comes after they have gone on: before that the list tells it.
	await held(page, true);
	await page.keyboard.type(" @Figure-1 or");
	await held(page, false);
	await expect.poll(all).toEqual([end, slip, "@Figure-1"]);
	// The caret comes to one, and goes again.
	await messageField(page).evaluate((el: HTMLTextAreaElement) =>
		el.setSelectionRange(1, 1),
	);
	for (let n = 0; n < 5; n++) await page.keyboard.press("ArrowRight");
	await expect(spoken(page)).toHaveText(end);
	const until = (await all()).length;
	await page.keyboard.press("End");
	await page.waitForTimeout(200);
	expect(await all()).toHaveLength(until);
	// And comes once more: that is news again.
	await select(page, 5);
	await page.keyboard.press("ArrowRight");
	await expect.poll(async () => (await all()).length).toBe(until + 1);
	expect((await all()).at(-1)).toBe(end);
	await page.keyboard.press("ControlOrMeta+a");
	await paste(page, "@RNA-001, @RNA-500, @RNA-501, @RNA-502 and @RNA-503");
	await expect(spoken(page)).toHaveText(
		/^2 things here are called “RNA-001”\. \S+ .*Arrow to choose\. .*“RNA-501” refers to nothing here\. And 2 more$/,
	);
});

/** What the pretended project finds, and each question kept. */
const KEPT = "(window.asked ??= []).push(typed); return theirs(typed);";

test("a sign stays while the sentence goes on behind it", async ({ page }) => {
	await withNames(page, KEPT);
	await open(page);
	await write(page, "Is @RNA-012:35-520");
	await expect(left(page)).toHaveText(["@RNA-012:35-520"]);
	const asked = async () => (await wasAsked(page)).length;
	await held(page, true);
	await page.keyboard.type(" ");
	await expect(left(page)).toHaveText(["@RNA-012:35-520"]);
	await held(page, false);
	await page.waitForTimeout(400);
	const before = await asked();
	await held(page, true);
	await page.keyboard.type("like the others of it");
	await expect(left(page)).toHaveText(["@RNA-012:35-520"]);
	await held(page, false);
	// Of the sentence nothing is looked for: the signs alone are, once the writing pauses.
	await page.waitForTimeout(400);
	expect((await asked()) - before).toBeLessThan(5);
});

test("a name that is completed has no reason that was said of its beginning", async ({
	page,
}) => {
	await withNames(page, asService('["Eps 1", "Eps 2"]'));
	await open(page);
	await write(page, "Is @Eps so");
	await expect(left(page)).toHaveText(["@Eps"]);
	await expect(spoken(page)).toContainText("“Eps” refers to nothing");
	await select(page, "Is @Eps".length);
	for (const sign of " 1:3-5") {
		await held(page, true);
		await page.keyboard.type(sign);
		// A listener would hear it once the writing pauses.
		await page.waitForTimeout(sign === "3" ? 900 : 60);
		if (sign !== " ") await expect(left(page)).toHaveCount(0);
		await expect(spoken(page)).not.toContainText("Eps 1");
		await held(page, false);
	}
	await expect(marks(page)).toHaveText(["@Eps 1:3-5"]);
	await expect(left(page)).toHaveCount(0);
});

test("of a pasted sentence only the first word is looked for, where that finds all", async ({
	page,
}) => {
	await withNames(page, KEPT);
	await open(page);
	await paste(page, "Is @RNA-04567 and of the others, too");
	await expect(left(page)).toHaveText(["@RNA-04567"]);
	expect(await wasAsked(page)).toEqual(["RNA-04567"]);
});

test("under the open list of a name is no sign", async ({ page }) => {
	await open(page);
	await write(page, "Is @RNA-00 or @RNA-0456 so");
	await expect(left(page)).toHaveCount(2);
	await select(page, "Is @RNA-0".length);
	await page.keyboard.press("Alt+ArrowDown");
	await expect(list(page)).toBeVisible();
	await expect(left(page)).toHaveText(["@RNA-0456"]);
	await page.keyboard.press("Escape");
	await expect(left(page)).toHaveCount(2);
});

test("of a name that is still written whoever listens hears when the writing pauses", async ({
	page,
}) => {
	await page.clock.install();
	await open(page);
	await write(page, "Is @RNA-04");
	await expect(rows(page).first()).toBeVisible();
	await page.clock.pauseAt(new Date(Date.now() + 60_000));
	const goesBy = (ms: number) => page.clock.runFor(ms);
	for (const letter of "517") {
		await page.keyboard.type(letter);
		await goesBy(400);
	}
	await expect(left(page)).toHaveText(["@RNA-04517"]);
	await expect(spoken(page)).toHaveText("");
	await goesBy(400);
	await expect(spoken(page)).toHaveText("“RNA-04517” refers to nothing here");
});

/** The caret, or a selection, in the box. */
const select = (page: Page, from: number, to = from) =>
	messageField(page).evaluate(
		(el: HTMLTextAreaElement, [from, to]) => el.setSelectionRange(from, to),
		[from, to],
	);

for (const [how, before, [from, to], keys, after, refers] of [
	[
		"a slip",
		"Is @Figrue-1 new?",
		[4, 10],
		"Figure",
		"Is @Figure-1 new?",
		"@Figure-1",
	],
	[
		"a letter too many",
		"Fold @RNAA-212 so",
		[10, 10],
		"Backspace",
		"Fold @RNA-212 so",
		"@RNA-212",
	],
	[
		"the letter before a stretch",
		"Fold @RNA-01x:35-52 so",
		[12, 13],
		"2",
		"Fold @RNA-012:35-52 so",
		"@RNA-012:35-52",
	],
	[
		"a dataset",
		"Fold @tRNA-contrls/RNA-001 so",
		[16, 16],
		"o",
		"Fold @tRNA-controls/RNA-001 so",
		"@tRNA-controls/RNA-001",
	],
	[
		"a name with spaces",
		"Fold @Clonf 7 of plate B so",
		[10, 11],
		"e",
		"Fold @Clone 7 of plate B so",
		"@Clone 7 of plate B",
	],
] as const)
	test(`${how} that is mended from its middle makes the name, and Enter sends it`, async ({
		page,
	}) => {
		await open(page);
		await write(page, before);
		await expect(marks(page)).toHaveCount(0);
		for (const isFast of [true, false]) {
			await select(page, from, to);
			if (keys === "Backspace") await page.keyboard.press(keys);
			else await page.keyboard.type(keys);
			if (isFast) {
				// Before anything was looked up.
				await page.keyboard.press("Enter");
				await expect(messageField(page)).toHaveValue("");
				const sent = page.locator('[data-slot="person-message"]').last();
				await expect(sent).toContainText(
					after.replace("@", "").replace("35-", "35–"),
				);
				await expect(sent.locator('[data-slot="ref-chip"]')).toHaveCount(2);
				await write(page, before);
				continue;
			}
			await expect(marks(page)).toHaveText([refers]);
			await expect(list(page)).toHaveCount(0);
			await expect(spoken(page)).toHaveText(refers);
			await expect(messageField(page)).toHaveValue(after);
		}
	});

test("where a mended word is no name yet, a pick takes the place of the whole of it", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	await write(page, "Is @Figrue-7 new?");
	await select(page, 4, 10);
	await page.keyboard.type("Fig");
	await listed(page, "Figure-2", "Figure-1");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @Figure-1 new?");
	// An "@" that is put before a word begins a name of its own.
	await select(page, 0, 17);
	await page.keyboard.type("Is loop so?");
	await select(page, 3);
	await page.keyboard.type("@Fig");
	await listed(page, "Figure-2", "Figure-1");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @Figure-2 loop so?");
});

test("an Enter behind the last letter of a mend is not for the row that was seen before it", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await write(page, "Is @Figrue-1 new?");
	await select(page, 4, 10);
	await page.keyboard.type("Figur");
	await listed(page, "Figure-2", "Figure-1");
	await held(page, true);
	await page.keyboard.type("e");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @Figure-1 new?");
	await held(page, false);
	await expect(messageField(page)).toHaveValue("");
	const sent = page.locator('[data-slot="person-message"]').last();
	await expect(sent).toContainText("Is Figure-1 new?");
});

/** Samples and clones enough for an answer to be cut, and one name that goes on where another ends. */
const series = () =>
	among(
		`[...Array.from({ length: 30 }, (_, n) => \`Clone \${n + 1} of plate B\`), ...Array.from({ length: 30 }, (_, n) => \`Sample \${n + 1}\`), "Sample 1 treated"]`,
	);

for (const [before, at, key, after] of [
	["Is @Samplx 1 treated so", 9, "e", "@Sample 1 treated"],
	["Is @Clonf 27 of plate B so", 8, "e", "@Clone 27 of plate B"],
	["Is @Sample 27x so", 13, "", "@Sample 27"],
	["Is @Clone 27 of plaxte B so", 19, "", "@Clone 27 of plate B"],
] as const)
	test(`of a name with spaces that is mended the whole counts: ${before}`, async ({
		page,
	}) => {
		await withNames(page, series());
		await open(page);
		const field = messageField(page);
		for (const isFast of [true, false]) {
			await field.fill(before);
			await page.waitForTimeout(400);
			await select(page, at, at + 1);
			if (isFast) await held(page, true);
			if (key) await page.keyboard.type(key);
			else await page.keyboard.press("Backspace");
			if (isFast) {
				await page.keyboard.press("Enter");
				await held(page, false);
				await expect(field).toHaveValue("");
				const sent = page.locator('[data-slot="person-message"]').last();
				await expect(sent).toContainText(`Is ${after.slice(1)} so`);
				await expect(sent.locator('[data-slot="ref-chip"]').last()).toHaveText(
					after.slice(1),
				);
				continue;
			}
			await expect(marks(page)).toHaveText([after]);
			await expect(field).toHaveValue(`Is ${after} so`);
			await expect(list(page)).toHaveCount(0);
		}
	});

for (const [before, at, key, after] of [
	["Is @Clone 7 of plate B:35-52 so", 23, "2", "@Clone 7 of plate B:25-52"],
	["Is @Clonf 7 of plate B:35-52 so", 8, "e", "@Clone 7 of plate B:35-52"],
] as const)
	test(`a name with spaces is whole with its stretch: ${before}`, async ({
		page,
	}) => {
		await withNames(page);
		await open(page);
		const field = messageField(page);
		for (const isFast of [true, false]) {
			await field.fill(before);
			await page.waitForTimeout(400);
			await select(page, at, at + 1);
			if (isFast) await held(page, true);
			await page.keyboard.type(key);
			if (isFast) {
				await page.keyboard.press("Enter");
				await held(page, false);
				await expect(field).toHaveValue("");
				const sent = page.locator('[data-slot="person-message"]').last();
				await expect(sent).toContainText(
					`Is ${after.slice(1).replace("-", "–")} so`,
				);
				continue;
			}
			await expect(marks(page)).toHaveText([after]);
			await expect(field).toHaveValue(`Is ${after} so`);
			await expect(list(page)).toHaveCount(0);
		}
	});

test("names that begin with the same words are told apart, in any order", async ({
	page,
}) => {
	await withNames(
		page,
		among(`["Clone 7 of plate B", "Clone 7 of plate C", "Clone 8 of plate B"]`),
	);
	await open(page);
	await paste(
		page,
		"Is @Clone 7 of plate D, @Clone 7 of plate C or @Clone 7 of plate B",
	);
	await expect(marks(page)).toHaveText([
		"@Clone 7 of plate C",
		"@Clone 7 of plate B",
	]);
	await page.waitForTimeout(200);
	await expect(left(page)).toHaveText(["@Clone 7 of plate"]);
	// And the sign stays under the last one while more is written behind it.
	await messageField(page).fill(
		"Is @Clone 7 of plate B like @Clone 7 of plate D",
	);
	await expect(left(page)).toHaveText(["@Clone 7 of plate"]);
	await held(page, true);
	await page.keyboard.type(" so");
	await page.waitForTimeout(400);
	await expect(left(page)).toHaveText(["@Clone 7 of plate"]);
});

for (const stretch of ["35-520", "35-", "52-35", "0-5"])
	test(`a wrong stretch refers to no shorter name: ${stretch}`, async ({
		page,
	}) => {
		await withNames(
			page,
			`const [, name, from, to] = /^(.+?):(\\d*)-?(\\d*)$/.exec(typed) ?? [, typed];
			const all = [...Array.from({ length: 30 }, (_, n) => "Sample " + (n + 1)), "Sample 1 treated"]
				.filter((one) => (from ? one.startsWith(name) && name.length >= one.length : one.startsWith(typed)));
			const goes = !from || (Number(from) > 0 && Number(to || from) >= Number(from) && Number(to || from) <= 72);
			const found = goes ? all.map((one) => record(one, from && to && { range: from + "–" + to })) : [];
			return { found: found.slice(0, 20), more: found.length > 20 };`,
		);
		await open(page);
		const field = messageField(page);
		const text = `Is @Sample 1 treated:${stretch}, so`;
		await paste(page, text);
		await expect(left(page)).toHaveText([`@Sample 1 treated:${stretch}`]);
		await expect(marks(page)).toHaveCount(0);
		await goTo(page, 0);
		await expect(why(page)).toHaveText(/“Sample 1 treated/);
		// And also where a word of it is mended, and sent at once.
		await field.fill(text.replace("Sample", "Sampxe"));
		await page.waitForTimeout(400);
		await select(page, 8, 9);
		await held(page, true);
		await page.keyboard.type("l");
		await page.keyboard.press("Enter");
		await held(page, false);
		await page.waitForTimeout(200);
		await expect(marks(page)).toHaveCount(0);
		await expect(
			page.locator('[data-slot="ref-chip"]').filter({ hasText: "Sample" }),
		).toHaveCount(0);
	});

/** As the service looks: each has 72 positions, and a dataset has a second name. */
/** With the datasets themselves, as the service lists them. */
const ANY_SET = `["RNA数据", "counts(1).csv", "RNA", "RNA数据/Alpha 1", "RNA数据/Alpha 2", "counts(1).csv/Beta 1", "plates/one/Gamma 1", "my set/Delta"]`;
const asService = (names: string, set = "([^/]+)") => `
	const [, within, asked] = /^(?:${set}\\/)?(.*)$/.exec(typed);
	const [, name = asked, from, , to = from] = /^(.+?):(\\d+)([-–]|\\.\\.)?(\\d+)?$/.exec(asked) ?? [];
	const all = ${names}.map((one) => /^(?:(.*)\\/)?(.*)$/.exec(one).slice(1).reverse());
	const its = all.filter(([one, set = "tRNA"]) =>
		(!within || within === "Dataset-2" || within === set) &&
		(from ? one.toLowerCase() === name.toLowerCase() && from > 0 && +to >= +from && to <= 72 : one.toLowerCase().startsWith(name.toLowerCase())));
	const found = its.map(([one, set = "tRNA"]) => record(one, {
		id: set + "/" + one,
		within: set,
		isShared: all.filter(([other]) => other === one).length > 1,
		...(from && { range: from === to ? from : from + "–" + to }),
	}));
	return { found: found.slice(0, 20), more: found.length > 20 };`;
const MANY = `[...Array.from({ length: 30 }, (_, n) => "Sample " + (n + 1)), "Sample 1 treated", ...Array.from({ length: 30 }, (_, n) => "5S-" + n), "5'UTR", "Probe (1)", "a/Probe (2)", "b/Probe (2)", "a/Clone 7 of plate B", "b/Clone 7 of plate B", "a/Twin-1", "b/Twin-1", "chr1:12 loop", "样本 1", "Sample 样本", "tRNA-Phe (E. coli)"]`;

for (const [text, words] of [
	["Is @Dataset-2/Sample 1 treated:35-52, so", null],
	["Is @tRNA/sample 1 treated:35-52 so", null],
	["Is @5'UTR:35-52. So", null],
	["Is @Dataset-2/5'UTR:35-52 so", null],
	["Is @Probe (1):35-52 so", null],
	["Is @a/Clone 7 of plate B:35-52 so", null],
	[
		"Is @Clone 7 of plate B:35-52, so",
		"2 things here are called “Clone 7 of plate B”",
	],
	["Is @5'UTR:35-520, so", "“5'UTR” ends before 520"],
	["Is @Sample 1:35-52, so", null],
	["看@Sample 1 treated:35-52的结构", null],
	["看@tRNA/样本 1:35-52的结构", null],
	["看@Sample 27:35-520的结构", "“Sample 27” ends before 520"],
	["Is @Sample 27:35-520, so", "“Sample 27” ends before 520"],
	[
		"Is @Dataset-2/Sample 1 treated:35-520, so",
		"“Sample 1 treated” ends before 520",
	],
] as const)
	test(`a stretch is of the whole name before it: ${text}`, async ({
		page,
	}) => {
		await withNames(page, asService(MANY));
		await open(page);
		await paste(page, text);
		const its = /@.*:[\d-]+/.exec(text)?.[0] ?? "";
		await expect(words ? left(page) : marks(page)).toHaveText([its]);
		await expect(words ? marks(page) : left(page)).toHaveCount(0);
		if (!words) return;
		await goTo(page, 0);
		await expect(why(page)).toContainText(words);
	});

for (const isFast of [true, false])
	test(`a stretch behind a name with a sign is mended whole, ${isFast ? "at once" : "slowly"}`, async ({
		page,
	}) => {
		await withNames(page, asService(MANY));
		await open(page);
		for (const name of ["Probe (1)", "Sample 27", "5'UTR", "5S-7"]) {
			const before = `Is @${name}:29-68 so`;
			await messageField(page).fill(before);
			await page.waitForTimeout(400);
			await select(page, before.indexOf("9-68"), before.indexOf("-68"));
			if (isFast) await held(page, true);
			await page.keyboard.type("5");
			if (isFast) {
				await page.keyboard.press("Enter");
				await held(page, false);
				await expect(messageField(page)).toHaveValue("");
				await expect(
					page
						.locator('[data-slot="person-message"]')
						.last()
						.locator('[data-slot="ref-chip"]')
						.last(),
				).toHaveText(`${name}:25–68`);
			} else await expect(marks(page)).toHaveText([`@${name}:25-68`]);
		}
	});

for (const between of [",", "和", " and "])
	test(`of two names next to each other each is one: ${between}`, async ({
		page,
	}) => {
		await withNames(page, asService(MANY));
		await open(page);
		const [one, two] = ["@a/Twin-1", "@b/Twin-1:35-52"];
		await paste(page, `Is ${one}${between}${two} so`);
		await expect(marks(page)).toHaveText([one, two]);
		await expect(left(page)).toHaveCount(0);
	});

test("in a sentence with two names each has its own stretch", async ({
	page,
}) => {
	await withNames(page, asService(MANY));
	await open(page);
	await paste(page, "Is @Sample 1 like tRNA/Sample 1:35-52 or not?");
	await expect(marks(page)).toHaveText(["@Sample 1"]);
});

for (const [before, at, picks, after] of [
	["Is @5'UxTR so", 7, null, "Is @5'UTR so"],
	["Is @Probe (x1) so", 11, null, "Is @Probe (1) so"],
	["Is @5'UxT so", 7, "5'UTR", "Is @5'UTR so"],
	["Is @Probx (1) so", 8, "Probe (1)", "Is @Probe (1) so"],
	["Is @Probe (x2) so", 11, "Probe (2)", "Is @a/Probe (2) so"],
	["Is (@Probe (x3)) so", 12, "Probe (1)", "Is (@Probe (1)) so"],
	["Is (@Prxobe) so", 7, "Probe (1)", "Is (@Probe (1)) so"],
	["Is @59'UTR:5 so", 5, null, "Is @5'UTR:5 so"],
	["Is @Probe (2x):5-6 so", 12, "Probe (2)", "Is @a/Probe (2) so"],
	["Is @Sample 20:1x3..13 so", 15, null, "Is @Sample 20:13..13 so"],
	["Is @chr1:12 lxop so", 13, "chr1:12 loop", "Is @chr1:12 loop so"],
	["看@Saxmple 26:20的结构", 4, null, "看@Sample 26:20的结构"],
	["看@59'UTR:5的结构", 3, null, "看@5'UTR:5的结构"],
	["Is @x样本 1 so", 4, null, "Is @样本 1 so"],
	["Is @tRNA-Phe (Ex. coli) so", 15, null, "Is @tRNA-Phe (E. coli) so"],
	["Is @样x本 1 so", 5, null, "Is @样本 1 so"],
	["Is @tRxNA/样本 1:21-35的 so", 6, null, "Is @tRNA/样本 1:21-35的 so"],
] as const)
	test(`a name with a sign in it is mended as one: ${before}`, async ({
		page,
	}) => {
		await withNames(page, asService(MANY));
		await open(page);
		await write(page, before);
		await select(page, at, at + 1);
		await page.keyboard.press("Backspace");
		if (picks) {
			await expect(chosen(page)).toContainText(picks);
			await page.keyboard.press("Enter");
		}
		await expect(marks(page)).toHaveCount(1);
		await expect(messageField(page)).toHaveValue(after);
		await expect(list(page)).toHaveCount(0);
	});

for (const [before, at, after] of [
	["Is @Sample 20:x13-520 so", 14, "Is @Sample 20:13-520 so"],
	["Is @Sample 20:1x3-520 so", 15, "Is @Sample 20:13-520 so"],
	["Is @Sample 20:13x-520 so", 16, "Is @Sample 20:13-520 so"],
	["Is @5'UTR:13-5x20 so", 14, "Is @5'UTR:13-520 so"],
	["Is @x5'UTR:13-520 so", 4, "Is @5'UTR:13-520 so"],
	["Is @5'xUTR:13-520 so", 6, "Is @5'UTR:13-520 so"],
	["Is @5S-x7:13-520 so", 7, "Is @5S-7:13-520 so"],
	["Is @5S-7:13.x.520 so", 12, "Is @5S-7:13..520 so"],
	["Is @Saxmple 20:13-520 so", 6, "Is @Sample 20:13-520 so"],
] as const)
	test(`a stretch that is too long is never made a shorter one: ${before}`, async ({
		page,
	}) => {
		await withNames(page, asService(MANY));
		await open(page);
		await write(page, before);
		await select(page, at, at + 1);
		await page.keyboard.press("Backspace");
		await page.waitForTimeout(400);
		await expect(messageField(page)).toHaveValue(after);
		await expect(page.getByRole("option")).toHaveCount(0);
		await page.keyboard.press("Enter");
		await expect(messageField(page)).toHaveValue("");
		expect(await referred(page)).toEqual([]);
	});

test("of a name that two things have both are offered, also where a stretch stands behind it", async ({
	page,
}) => {
	await withNames(page, asService(MANY));
	await open(page);
	await write(page, "Is @Twxin-1:35-52 so");
	await select(page, 6, 7);
	await page.keyboard.press("Backspace");
	await expect(rows(page)).toHaveCount(2);
});

test("a name is known where the sentence goes on right behind it", async ({
	page,
}) => {
	await withNames(page, asService(MANY));
	await open(page);
	await paste(page, "看@Sample 1 treated的结构和@Sample 27的，@Sample 样本 so");
	await expect(marks(page)).toHaveText([
		"@Sample 1 treated",
		"@Sample 27",
		"@Sample 样本",
	]);
	await expect(left(page)).toHaveCount(0);
});

for (const [text, words] of [
	["Is @RNA数据/Alpha 1:3-5 so", "@RNA数据/Alpha 1:3-5"],
	["看@RNA数据/Alpha 2的结构", "@RNA数据/Alpha 2"],
	["Is @counts(1).csv/Beta 1 so", "@counts(1).csv/Beta 1"],
	["Is @plates/one/Gamma 1:3-5 so", "@plates/one/Gamma 1:3-5"],
	["Is @my set/Delta so", "@my set/Delta"],
	["Is @RNA:3-5 so", "@RNA:3-5"],
] as const)
	for (const how of ["written", "pasted"])
		test(`a dataset can be called anything: ${text}, ${how}`, async ({
			page,
		}) => {
			await withNames(page, asService(ANY_SET, "(.+)"));
			await open(page);
			await (how === "written" ? write : paste)(page, text);
			await expect(marks(page)).toHaveText([words]);
			await expect(left(page)).toHaveCount(0);
		});

for (const between of ["和", ",", "、", ";"])
	test(`a second name without its "@" stays in the sentence: ${between}`, async ({
		page,
	}) => {
		await withNames(page, asService(MANY));
		await open(page);
		await paste(page, `看@a/Twin-1${between}b/Twin-1比较`);
		await expect(marks(page)).toHaveText(["@a/Twin-1"]);
		await page.waitForTimeout(400);
		await expect(marks(page)).toHaveText(["@a/Twin-1"]);
	});

for (const [text, one] of [
	["Is @RNA-13 like @riboswitch-set/RNA-130 so", "@riboswitch-set/RNA-130"],
	["See @Figure one in the folder plots/Figure-2 so", undefined],
	["Is @Clone 9 of set/RNA-130 so", undefined],
] as const)
	for (const how of ["written", "pasted"])
		test(`what stands before a "/" is a dataset, and no sentence: ${text}, ${how}`, async ({
			page,
		}) => {
			await open(page);
			await (how === "written" ? write : paste)(page, text);
			await expect(marks(page)).toHaveText(one ? [one] : []);
			await page.waitForTimeout(500);
			await expect(marks(page)).toHaveText(one ? [one] : []);
		});

test("of a sentence without spaces only so many beginnings are looked for", async ({
	page,
}) => {
	await withNames(
		page,
		`(window.asked ??= []).push(typed);
		return { found: [record(typed + "x")], more: true };`,
	);
	await open(page);
	await paste(page, "看@A1细B2胞C3细D4胞E5细F6胞G7细H8胞I9细 so it goes on");
	await expect.poll(async () => (await wasAsked(page)).length).toBe(8);
	await page.waitForTimeout(400);
	expect((await wasAsked(page)).length).toBe(8);
});

test("a name in two kinds of writing is one, also where many begin like it", async ({
	page,
}) => {
	await withNames(
		page,
		asService('Array.from({ length: 30 }, (_, n) => "HEK293细胞-" + (n + 1))'),
	);
	await open(page);
	await paste(page, "Is @HEK293细胞-27 so");
	await expect(marks(page)).toHaveText(["@HEK293细胞-27"]);
	// Mended in it, at its change of writing, and with a stretch before the next word.
	for (const [before, at, after] of [
		["Is @HExK293细胞-27 so", 6, "@HEK293细胞-27"],
		["Is @HEK293x细胞-27 so", 10, "@HEK293细胞-27"],
		["Is @tRNA/HEK293细胞-2x9:4-9的结构", 19, "@tRNA/HEK293细胞-29:4-9"],
		["Is @HEK293细胞-2x9:4-9,tRNA/HEK293细胞-3", 14, "@HEK293细胞-29:4-9"],
		["看@HExK293细胞-28、tRNA/HEK293细胞-3的", 4, "@HEK293细胞-28"],
	] as const) {
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type(before);
		await select(page, at, at + 1);
		await page.keyboard.press("Backspace");
		await expect(marks(page)).toHaveText([after]);
		await expect(list(page)).toHaveCount(0);
		await expect(left(page)).toHaveCount(0);
	}
});

test("of names that are pasted one after the other none has the reason of the last", async ({
	page,
}) => {
	await withNames(page, series());
	await open(page);
	await paste(page, "Is @Clone 77 so");
	await expect(left(page)).toHaveCount(1);
	await held(page, true);
	await page.keyboard.press("ControlOrMeta+a");
	await paste(page, "Is @Clone 7 of plate B so");
	await page.waitForTimeout(300);
	await expect(left(page)).toHaveCount(0);
	await held(page, false);
	await expect(marks(page)).toHaveText(["@Clone 7 of plate B"]);
});

test("the key and Enter at once take the one thing that is offered", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await write(page, "Fold @Clone 7 of it");
	await expect(left(page)).toHaveCount(1);
	await select(page, "Fold @Clo".length);
	await held(page, true);
	await page.keyboard.press("Alt+ArrowDown");
	await page.keyboard.press("Enter");
	await held(page, false);
	await expect(messageField(page)).toHaveValue("Fold @Clone 7 of plate B it");
});

test("of two names that begin with the same word each has its own reason", async ({
	page,
}) => {
	await withNames(
		page,
		`const [, name, from, to] = /^(.+):(\\d+)(?:-(\\d+))?$/.exec(typed) ?? [, typed];
		const all = ["Clone 7 of plate B", "Clone 7 of plate C"].filter((one) => (from ? one === name : one.startsWith(name)));
		return { found: all.filter(() => (to ?? from ?? 1) <= 72).map((one) => record(one, from && { range: from + "–" + (to ?? from) })) };`,
	);
	await open(page);
	await paste(
		page,
		"Is @Clone 7 of plate B:35-520 like @Clone 7 of plate C:80-90",
	);
	await expect(left(page)).toHaveCount(2);
	for (const [n, reason] of [
		`“Clone 7 of plate B” ends before 520${KEY}`,
		`“Clone 7 of plate C” ends before 80${KEY}`,
	].entries()) {
		await goTo(page, n);
		await expect(why(page)).toHaveText(reason);
	}
	// And another stretch of it does not have that one's until it is known.
	await held(page, true);
	await page.keyboard.press("ControlOrMeta+a");
	await paste(page, "Is @Clone 7 of plate C:81-90 so");
	await page.waitForTimeout(300);
	await expect(left(page)).toHaveCount(0);
	await held(page, false);
	await expect(left(page)).toHaveCount(1);
});

test("a wrong stretch is told also where many names begin like that one", async ({
	page,
}) => {
	await withNames(page, series());
	await open(page);
	await paste(page, "Is @Clone 7 of plate B:35-520 so");
	await expect(left(page)).toHaveText(["@Clone 7 of plate B:35-520"]);
	await goTo(page, 0);
	await expect(why(page)).toHaveText(
		`“Clone 7 of plate B” ends before 35${KEY}`,
	);
});

test("of a name with spaces the sign says what is wrong with its stretch", async ({
	page,
}) => {
	await open(page);
	await paste(
		page,
		"Is @Clone 7 of plate B:35-52 like @Clone 7 of plate B:35-520 so",
	);
	await expect(marks(page)).toHaveText(["@Clone 7 of plate B:35-52"]);
	await expect(left(page)).toHaveText(["@Clone 7 of plate B:35-520"]);
	await goTo(page, 0);
	await expect(why(page)).toHaveText("“Clone 7 of plate B” ends before 520");
});

test("a pick for a word that is mended takes the rest of it, and the words with a slip behind it", async ({
	page,
}) => {
	await withNames(page, series());
	await open(page);
	const field = messageField(page);
	await field.fill("Is @Clonxe 7 of plaxte B so");
	await page.waitForTimeout(400);
	await select(page, 9);
	await page.keyboard.press("Backspace");
	await expect(rows(page)).not.toHaveCount(0);
	for (let n = 0; n < 6; n++) await page.keyboard.press("ArrowDown");
	await expect(chosen(page)).toHaveText("Clone 7 of plate B");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @Clone 7 of plate B so");
	// What is a whole name can still be the beginning of another.
	await field.fill("Is @Sample x so");
	await page.waitForTimeout(400);
	await select(page, 11, 12);
	await page.keyboard.type("2");
	await expect(rows(page)).toHaveText([
		"Sample 2",
		...Array.from({ length: 10 }, (_, n) => `Sample ${20 + n}`),
	]);
	// An "@" that is only now written before words does not take them.
	await field.fill(" 9 of plate B so");
	await select(page, 0);
	await page.keyboard.type("@Clone");
	await expect(rows(page)).toHaveCount(20);
	await expect(marks(page)).toHaveCount(0);
});

test("what is taken away behind the caret is looked up as well", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	const field = messageField(page);
	const mends = async () => {
		await field.fill("Fold @RNAxA-212 so");
		await page.waitForTimeout(400);
		await select(page, 10);
		await page.keyboard.press("Backspace");
		await expect(rows(page).first()).toHaveText(/^RNA-001/);
	};
	await mends();
	await page.keyboard.press("Delete");
	await expect(marks(page)).toHaveText(["@RNA-212"]);
	await expect(list(page)).toHaveCount(0);
	// And an Enter waits for that.
	await mends();
	await held(page, true);
	await page.keyboard.press("Delete");
	await page.keyboard.press("Enter");
	await held(page, false);
	await expect(field).toHaveValue("");
	const sent = page.locator('[data-slot="person-message"]').last();
	await expect(sent).toContainText("Fold RNA-212 so");
	await expect(sent.locator('[data-slot="ref-chip"]')).toHaveCount(2);
});

test("nothing more is asked for a text that is gone", async ({ page }) => {
	await withNames(page, among(`["Figure-1"]`));
	await open(page);
	await messageField(page).focus();
	await held(page, true);
	await paste(
		page,
		Array.from({ length: 20 }, (_, n) => `@Slip-${n + 1}`).join(" and "),
	);
	await page.waitForTimeout(300);
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.press("Backspace");
	await held(page, false);
	await page.waitForTimeout(400);
	expect(await wasAsked(page)).toHaveLength(1);
});

test("a pick in a name with spaces takes the place of the words that are its own", async ({
	page,
}) => {
	await withNames(page, series());
	await open(page);
	const field = messageField(page);
	const goes = async (before: string, at: number, row: string) => {
		await field.fill(before);
		await page.waitForTimeout(400);
		await select(page, at, at + 1);
		await page.keyboard.press("Backspace");
		await expect(rows(page).filter({ hasText: row }).first()).toBeVisible();
	};
	// What stands there is chosen.
	await goes("Is @Clonf 7 of plate B. So", 8, "Clone 7 of plate B");
	await expect(chosen(page)).toHaveText("Clone 7 of plate B");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @Clone 7 of plate B. So");
	// Another one takes its place.
	await goes("Is @Clonf 9 of plate B so", 8, "Clone 2 of plate B");
	for (let n = 0; n < 7; n++) await page.keyboard.press("ArrowUp");
	await expect(chosen(page)).toHaveText("Clone 2 of plate B");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @Clone 2 of plate B so");
	// Of the sentence nothing goes.
	await goes("Is @Samplx we treated so", 9, "Sample 1");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @Sample 1 we treated so");
	// Whoever is as quick as that has not seen what is chosen.
	await goes("Is @Clonf 77 of plate B so", 8, "Clone 1 of plate B");
	await held(page, true);
	await page.keyboard.type("e");
	await page.keyboard.press("Enter");
	await held(page, false);
	await expect(rows(page).first()).toHaveText("Clone 1 of plate B");
	await expect(field).toHaveValue("Is @Clone 77 of plate B so");
});

test("the one thing that is found is not taken for a name that says another", async ({
	page,
}) => {
	await withNames(page, among(`["Clone 7 of plate B", "Stem 3 left"]`));
	await open(page);
	const field = messageField(page);
	await write(page, "Is @Clonf 8 of plate B so");
	await select(page, 8, 9);
	await held(page, true);
	await page.keyboard.type("e");
	await page.keyboard.press("Enter");
	await held(page, false);
	await listed(page, "Clone 7 of plate B");
	await expect(field).toHaveValue("Is @Clone 8 of plate B so");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @Clone 7 of plate B so");
	// "left" is a word of the sentence here.
	await field.fill("Is @Stxm we left so");
	await select(page, 6, 7);
	await page.keyboard.type("e");
	await listed(page, "Stem 3 left");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @Stem 3 left we left so");
});

test("where the whole of a mended word cannot be looked up, nothing is picked for it", async ({
	page,
}) => {
	await withNames(
		page,
		`if (typed === "RNA-212" && window.fails) throw new Error("no answer");
		return theirs(typed);`,
	);
	await open(page);
	await write(page, "Is @RNAA-212 so");
	await page.evaluate(() => Object.assign(window, { fails: true }));
	await select(page, 8);
	await page.keyboard.press("Backspace");
	await expect(list(page)).toContainText("could not look");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @RNA-212 so");
});

test("in writing without spaces a pick takes no more than the end of its name", async ({
	page,
}) => {
	await withNames(
		page,
		`return { found: ["样本一", "样本二"].filter((one) => one.startsWith(typed)).map((one) => record(one)) };`,
	);
	await open(page);
	const field = messageField(page);
	for (const [n, whole] of [
		"比较@样本一的结构很好，再说",
		"比较@样本二一的结构很好，再说",
	].entries()) {
		await field.fill("比较@样品一的结构很好，再说");
		await select(page, 4, 5);
		await page.keyboard.insertText("本");
		await listed(page, "样本一", "样本二");
		for (let k = 0; k < n; k++) await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Enter");
		await expect(field).toHaveValue(whole);
	}
});

test("what was written comes back with an undo, and is looked up then", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await held(page, true);
	await write(page, "Is @Figure-2 so");
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.press("Backspace");
	await expect(messageField(page)).toHaveValue("");
	await held(page, false);
	await page.waitForTimeout(300);
	await expect(marks(page)).toHaveCount(0);
	await page.keyboard.press("ControlOrMeta+z");
	await expect(messageField(page)).toHaveValue("Is @Figure-2 so");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
});

/** Studio finds in the names that are given, of which an answer has twenty at most. */
const among = (names: string) => `
	const names = ${names};
	const its = names.filter((one) => one.toLowerCase().startsWith(typed.toLowerCase()));
	const all = [...its.filter((one) => one === typed), ...its.filter((one) => one !== typed)];
	(window.asked ??= []).push(typed);
	return { found: all.slice(0, 20).map((one) => record(one)), more: all.length > 20 };`;
const wasAsked = (page: Page) =>
	page.evaluate(() => (window as unknown as { asked?: string[] }).asked ?? []);

test("of names that begin alike a pasted one is the longest that stands there, before any sign", async ({
	page,
}) => {
	await withNames(
		page,
		among(
			'[...Array.from({ length: 30 }, (_, n) => "Sample " + (n + 1)), "Sample 1 treated"]',
		),
	);
	await open(page);
	await paste(
		page,
		"Is @Sample 1 treated like @Sample 27, @Sample 1 or (@Sample 3)?",
	);
	await expect(marks(page)).toHaveText([
		"@Sample 1 treated",
		"@Sample 27",
		"@Sample 1",
		"@Sample 3",
	]);
	await expect(left(page)).toHaveCount(0);
});

test("nothing is said of a name that Studio cannot be sure of, and what it knows is said as it is", async ({
	page,
}) => {
	await withNames(
		page,
		`const dataset = { id: "d", kind: "dataset", name: "tRNA-controls" };
		const fold = record("Fold-1", { within: "one", isShared: true });
		if (typed === "Dataset-2") return { found: [dataset] };
		if (typed === "Fold-1") return { found: [fold] };
		if (typed === "Many-1") return { found: [], more: true };
		if (typed === "Twin-1") return { found: [record("Twin-1"), record("Twin-1", { id: "2" })], more: true };
		return { found: [] };`,
	);
	await open(page);
	await paste(page, "Is @Dataset-2 or @Fold-1 or @Many-1 or @Twin-1 or @No-1?");
	await expect(left(page)).toHaveText([
		"@Dataset-2",
		"@Fold-1",
		"@Twin-1",
		"@No-1",
	]);
	for (const [n, says] of [
		`“Dataset-2” refers to nothing here${KEY}`,
		`Several things here are called “Fold-1”${KEY}`,
		`Several things here are called “Twin-1”${KEY}`,
		"“No-1” refers to nothing here",
	].entries()) {
		await goTo(page, n);
		await expect(why(page)).toHaveText(says);
	}
});

test("Studio is asked for each name once, for 32 at most, and only one more while it cannot look", async ({
	page,
}) => {
	await withNames(
		page,
		`${among("[]").replace("return {", 'if (window.broken) throw new Error("nothing answers"); return {')}`,
	);
	await open(page);
	const breaks = (isBroken: boolean) =>
		page.evaluate((isBroken) => {
			Object.assign(window, { broken: isBroken, asked: [] });
		}, isBroken);
	const slips = Array.from({ length: 40 }, (_, n) => `@Slip-${n + 1}`).join(
		" ",
	);
	await breaks(true);
	await paste(page, slips);
	await expect.poll(async () => (await wasAsked(page)).length).toBe(1);
	await page.waitForTimeout(400);
	expect(await wasAsked(page)).toHaveLength(1);
	await expect(left(page)).toHaveCount(0);
	// It can look again: whoever writes on has the signs.
	await breaks(false);
	await page.keyboard.type(" @Slip-1 and");
	await expect(left(page)).toHaveCount(33);
	await page.keyboard.type(" so on");
	await page.waitForTimeout(500);
	const asked = (await wasAsked(page)).filter((one) => /^Slip-\d+$/.test(one));
	expect(asked).toHaveLength(new Set(asked).size);
	expect(asked).toHaveLength(32);
});

test("a press leaves the caret where it is, and the pick takes the place of the whole name", async ({
	page,
}) => {
	await open(page);
	await write(page, "Fold @Clone 7 of it and @RNA-01 so");
	await expect(left(page)).toHaveText(["@Clone 7 of", "@RNA-01"]);
	const field = messageField(page);
	const caret = () =>
		field.evaluate((el: HTMLTextAreaElement) => el.selectionStart);
	const { x, y } = await goTo(page, 0);
	await page.mouse.click(x, y);
	await listed(page, "Clone 7 of plate B");
	const at = await caret();
	expect(at).toBeGreaterThan("Fold @".length);
	expect(at).toBeLessThan("Fold @Clone".length);
	await page.keyboard.press("ArrowRight");
	await listed(page, "Clone 7 of plate B");
	await page.keyboard.press("Enter");
	const picked = "Fold @Clone 7 of plate B it and";
	await expect(field).toHaveValue(`${picked} @RNA-01 so`);
	// Whoever leaves the name has left the list.
	const other = await goTo(page, 0);
	await page.mouse.click(other.x, other.y);
	await expect(rows(page).first()).toHaveText("RNA-010");
	await page.keyboard.press("End");
	await expect(list(page)).toHaveCount(0);
	// Escape is for the list that is there, and not for the next one.
	await page.mouse.click(other.x, other.y);
	await page.keyboard.press("Escape");
	await expect(list(page)).toHaveCount(0);
	await page.mouse.click(other.x, other.y);
	await select(page, `${picked} @RNA-01`.length);
	await page.keyboard.type("3x");
	await page.keyboard.press("Backspace");
	await page.keyboard.press("Backspace");
	await expect(rows(page).first()).toHaveText("RNA-010");
	await page.keyboard.press("Escape");
	// And whoever writes in it looks for what stands there then.
	await page.mouse.click(other.x, other.y);
	await field.evaluate((el: HTMLTextAreaElement, at) => {
		el.setSelectionRange(at, at);
	}, `${picked} @RNA-0`.length);
	await page.keyboard.type("5");
	await expect(marks(page)).toHaveText(["@Clone 7 of plate B", "@RNA-051"]);
	await expect(list(page)).toHaveCount(0);
	await expect(field).toHaveValue(`${picked} @RNA-051 so`);
	// A selection that ends in a name is a selection.
	await page.keyboard.press("End");
	await page.keyboard.type(" @RNA-01 so");
	await expect(left(page)).toHaveCount(1);
	const last = await goTo(page, 0);
	await page.keyboard.press("Home");
	await page.keyboard.down("Shift");
	await page.mouse.click(last.x, last.y);
	await page.keyboard.up("Shift");
	await page.waitForTimeout(200);
	await expect(list(page)).toHaveCount(0);
});

test("the reason goes when the person writes, scrolls or leaves the box, and is true when it is read", async ({
	page,
}) => {
	await page.clock.install();
	await open(page);
	await paste(page, `Is @Figure-3 so?${"\nand on".repeat(12)}`);
	await page.clock.runFor(800);
	const field = messageField(page);
	await field.evaluate((el: HTMLTextAreaElement) => {
		const end = el.value.indexOf("\n");
		el.setSelectionRange(end, end);
		el.scrollTo(0, 0);
	});
	await expect(left(page)).toHaveText(["@Figure-3"]);
	const says = "“Figure-3” refers to nothing here";
	// The box can still tell of a scroll that is over.
	const reads = () =>
		expect(async () => {
			const { x, y } = await goTo(page, 0);
			await page.mouse.move(x + 2, y);
			await page.waitForTimeout(100);
			await page.clock.runFor(400);
			await expect(why(page)).toHaveText(says, { timeout: 1000 });
		}).toPass();
	await reads();
	await page.keyboard.type("O");
	await expect(why(page)).toHaveCount(0);
	await page.keyboard.press("Backspace");
	await reads();
	await page.mouse.wheel(0, 40);
	await expect(why(page)).toHaveCount(0);
	// Where the caret is in it, it goes with the name out of sight.
	await field.evaluate((el: HTMLTextAreaElement) => {
		el.scrollTo(0, 0);
		el.setSelectionRange(5, 5);
	});
	await page.keyboard.press("ArrowRight");
	await expect(why(page)).toHaveText(says);
	// It goes with its name.
	const y = (await why(page).boundingBox())?.y ?? 0;
	await field.evaluate((el) => el.scrollTo(0, 6));
	await expect
		.poll(async () => Math.round(y - ((await why(page).boundingBox())?.y ?? 0)))
		.toBe(6);
	await field.evaluate((el) => el.scrollTo(0, 200));
	await expect(why(page)).toHaveCount(0);
	await field.evaluate((el) => el.scrollTo(0, 0));
	await page.keyboard.press("ArrowRight");
	await expect(why(page)).toHaveText(says);
	await field.blur();
	await expect(why(page)).toHaveCount(0);
	// The agent has drawn it since.
	await page.evaluate(() => window.shellDev?.draws("Figure-3"));
	await page.clock.runFor(11_000);
	await expect(left(page)).toHaveCount(1);
	await goTo(page, 0);
	await page.clock.runFor(800);
	await expect(marks(page)).toHaveText(["@Figure-3"]);
	await expect(left(page)).toHaveCount(0);
	await expect(why(page)).toHaveCount(0);
});

test("what a bench writes behind an @ is left alone", async ({ page }) => {
	await open(page);
	await write(
		page,
		"Kept @37 °C, @37C or @4°C, then @RT with @Jonas and @property, not @Jonas-2",
	);
	await expect(left(page)).toHaveText(["@Jonas-2"]);
	await expect(spoken(page)).toHaveText("“Jonas-2” refers to nothing here");
});

test("a press on the sign, or Alt and the down key, leads to what there is to pick", async ({
	page,
}) => {
	await open(page);
	await write(page, "Fold @RNA-001 like @Clone 7 of it and @Figre-2");
	await expect(left(page)).toHaveCount(3);
	const field = messageField(page);
	const { x, y } = await goTo(page, 0);
	await expect(field).toHaveCSS("cursor", "pointer");
	await page.mouse.click(x, y);
	await expect(rows(page)).toHaveCount(2);
	await expect(why(page)).toHaveCount(0);
	// While there is something to pick for it, it is no slip.
	await expect(left(page)).toHaveCount(2);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	const first = "Fold @tRNA-controls/RNA-001 like @Clone 7 of";
	await expect(field).toHaveValue(`${first} it and @Figre-2`);
	await expect(marks(page)).toHaveText(["@tRNA-controls/RNA-001"]);
	// The whole of what it goes under gives way.
	for (let n = 0; n < first.length - 28; n++)
		await page.keyboard.press("ArrowRight");
	await page.keyboard.press("Alt+ArrowDown");
	await listed(page, "Clone 7 of plate B");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue(
		"Fold @tRNA-controls/RNA-001 like @Clone 7 of plate B it and @Figre-2",
	);
	await expect(marks(page)).toHaveCount(2);
	// For a slip there is nothing to pick: the press is a press.
	const slip = await goTo(page, 0);
	await expect(field).not.toHaveCSS("cursor", "pointer");
	await page.mouse.click(slip.x, slip.y);
	await expect(why(page)).toHaveText("“Figre-2” refers to nothing here");
	await expect(list(page)).toHaveCount(0);
});

test("a pick for a sign takes nothing of what stands behind it", async ({
	page,
}) => {
	await open(page);
	// " B" is also the end of the other name.
	await paste(page, "@Clone 7 of plate B and @RNA-001 B");
	await expect(marks(page)).toHaveCount(1);
	const { x, y } = await goTo(page, 0);
	await page.mouse.click(x, y);
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue(
		"@Clone 7 of plate B and @riboswitch-set/RNA-001 B",
	);
});

test("the sign stays while the caret goes, and a name is looked for once while it is typed", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await write(page, "Is @Figre-2");
	await expect(left(page)).toHaveText(["@Figre-2"]);
	await held(page, true);
	await page.keyboard.press("ArrowLeft");
	await page.waitForTimeout(400);
	await expect(left(page)).toHaveText(["@Figre-2"]);
	await held(page, false);
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("@RNA-00");
	await expect(rows(page)).not.toHaveCount(0);
	await page.evaluate(() =>
		Object.assign(window, { names: { waiting: [], isHeld: true } }),
	);
	await page.keyboard.type("2");
	await page.waitForTimeout(500);
	const asked = await page.evaluate(
		() => (window as unknown as { names: Names }).names.waiting.length,
	);
	expect(asked).toBe(1);
});

test("a pasted name is looked for at once, and by the box that is seen alone", async ({
	page,
}) => {
	await page.clock.install();
	await withNames(page);
	await open(page, { width: 640, height: 512 });
	await page
		.getByRole("group", { name: "Canvas or agent" })
		.getByRole("button", { name: /^Agent/ })
		.click();
	await page.clock.runFor(500);
	await expect(page.locator('[data-slot="message-field"]')).toHaveCount(2);
	await held(page, true);
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.evaluate(() => navigator.clipboard.writeText("Is @Figure-2"));
	await page.locator('[data-slot="message-field"]:visible').focus();
	await page.keyboard.press("ControlOrMeta+v");
	const asked = () =>
		page.evaluate(
			() => (window as unknown as { names: Names }).names.waiting.length,
		);
	await page.clock.runFor(30);
	expect(await asked()).toBe(1);
	await page.clock.runFor(600);
	expect(await asked()).toBe(1);
});

test("a pasted name with spaces is found where its first word begins too many", async ({
	page,
}) => {
	await withNames(
		page,
		`const all = Array.from({ length: 30 }, (_, n) => record("Clone " + (n + 1) + " of plate B"));
		const found = all.filter(({ name }) => name.startsWith(typed));
		return { found: found.slice(0, 20), more: found.length > 20 };`,
	);
	await open(page);
	await paste(
		page,
		"Is @Clone 27 of plate B shorter than @Clone 41 of plate B?",
	);
	await expect(marks(page)).toHaveText(["@Clone 27 of plate B"]);
	await expect(left(page)).toHaveText(["@Clone"]);
	await goTo(page, 0);
	await expect(why(page)).toHaveText(`“Clone” refers to nothing here${KEY}`);
});

test("where Studio cannot look nothing is said of a name, and code is code", async ({
	page,
}) => {
	await open(page, { refers: "broken" });
	await write(page, "Is @Figre-2 there?");
	await page.waitForTimeout(600);
	await expect(left(page)).toHaveCount(0);
	await open(page);
	await paste(
		page,
		"`@property` and\n```\n@dataclass\n```\nand @样本一的 or @Figre-2",
	);
	await expect(left(page)).toHaveText(["@Figre-2"]);
	// A picture of a name behind an explanation takes no press from the names under it.
	await write(
		page,
		" @RNA-001 is in the first line of this message, and @Figre-2",
	);
	await expect(left(page)).toHaveCount(3);
	await goTo(page, 2);
	await expect(why(page)).toBeVisible();
	const under = await why(page).evaluate((tip) => {
		const { x, y } = tip.getBoundingClientRect();
		return document.elementFromPoint(x + 8, y + 8)?.contains(tip);
	});
	expect(under).not.toBe(true);
});

test("what was not there is looked for again when the person comes back", async ({
	page,
}) => {
	await page.clock.install();
	await open(page);
	await write(page, "Is @Figure-3 there?");
	await page.clock.runFor(400);
	await expect(left(page)).toHaveText(["@Figure-3"]);
	await page.evaluate(() => window.shellDev?.draws("Figure-3"));
	await page.clock.runFor(11_000);
	await page.locator("body").click({ position: { x: 5, y: 400 } });
	await messageField(page).focus();
	await page.clock.runFor(400);
	await expect(marks(page)).toHaveText(["@Figure-3"]);
	await expect(left(page)).toHaveCount(0);
});

test("Enter waits for what the list will say, and never sends half a sentence", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await held(page, true);
	await write(page, "Is @experiment");
	await page.keyboard.press("Enter");
	await expect(list(page)).toHaveText("Looking…");
	// There is one: that was meant.
	await held(page, false);
	await expect(messageField(page)).toHaveValue("Is @Experiment-004 ");
	await held(page, true);
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @fig");
	await page.keyboard.press("Enter");
	await expect(list(page)).toHaveText("Looking…");
	await expect(messageField(page)).toHaveValue("Is @fig");
	await held(page, false);
	await listed(page, "Figure-2", "Figure-1");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @Figure-2 ");
	// The row that is seen is still what is typed: it is taken before the answer.
	await page.keyboard.type("or @fi");
	await listed(page, "Figure-2", "Figure-1");
	await held(page, true);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.type("g");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @Figure-2 or @Figure-1 ");
	await held(page, false);
	// A row that is no longer what is typed is not taken.
	await page.keyboard.type("or @f");
	await listed(page, "Figure-2", "Figure-1");
	await held(page, true);
	await page.keyboard.press("Backspace");
	await page.keyboard.type("s");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(200);
	await expect(messageField(page)).toHaveValue(/ or @s$/);
	await held(page, false);
	await listed(page, "Stem-3", "riboswitch-set");
	await expect(messageField(page)).toHaveValue(/ or @s$/);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue(/ or @Stem-3 $/);
	// An Enter on what nothing begins with was meant for the message: it goes out as soon as that is known.
	await held(page, true);
	await page.keyboard.type("and @someone");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(200);
	await expect(messageField(page)).toHaveValue(/ and @someone$/);
	await held(page, false);
	await expect(messageField(page)).toHaveValue("");
	await expect(
		page.locator('[data-slot="person-message"]').last(),
	).toContainText("@someone");
	// What nothing begins with is not looked for again: there Enter sends, and waits for no answer.
	await held(page, true);
	await page.keyboard.type("or @qq");
	await expect(list(page)).toHaveText("Looking…");
	await held(page, false);
	await expect(list(page)).toHaveCount(0);
	await held(page, true);
	await page.keyboard.type("q");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
});

test("where Studio cannot look, the list says so, and Enter tries again", async ({
	page,
}) => {
	await withNames(page, 'throw new Error("nothing answers");');
	await open(page);
	// Of all that is typed at once: said of a part of it, it would be of a try that is still on its way.
	await held(page, true);
	await write(page, "Is @fig");
	await held(page, false);
	const says = "Studio could not look for names. Enter tries again.";
	await expect(list(page)).toHaveText(says);
	// It was meant for the list: half a sentence does not go out.
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @fig");
	// The second one was meant for the message, and the list says so.
	const then = "Studio could not look for names. Enter sends this as text.";
	await expect(list(page)).toHaveText(then);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.type("Is @fig");
	await expect(list(page)).toHaveText(says);
	// And whoever writes on is not held up.
	await page.keyboard.type(" done?");
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
});

test("more than the list holds is said under it, and the arrows go round", async ({
	page,
}) => {
	await open(page);
	await write(page, "@rna");
	await expect(rows(page)).toHaveCount(20);
	await expect(list(page)).toContainText("Type to find the others.");
	await page.keyboard.press("ArrowUp");
	await expect(chosen(page)).toHaveText(/^RNA-020/);
	await expect(chosen(page)).toBeInViewport({ ratio: 1 });
	await expect(list(page).getByText("Type to")).toBeInViewport({
		ratio: 1,
	});
	await page.keyboard.press("ArrowDown");
	await expect(chosen(page)).toHaveText(/^RNA-001/);
	await expect(chosen(page)).toBeInViewport({ ratio: 1 });
});

test("the marks lie under their words, on every line and with a scrolled text", async ({
	page,
}) => {
	await open(page, {
		stored: { [layoutKey("alpha")]: { version: 1, agentWidth: 340 } },
	});
	for (let n = 0; n < 9; n++) {
		await messageField(page).focus();
		// Typed key by key it would take a slow machine a minute.
		await page.keyboard.insertText("Compare the two of them with ");
		await page.keyboard.type("@fig");
		await expect(rows(page)).toHaveCount(2);
		await page.keyboard.press("Enter");
	}
	await expect(marks(page)).toHaveCount(9);
	const off = () =>
		messageField(page).evaluate((el) => {
			const field = el as HTMLTextAreaElement;
			const copy = field.parentElement?.querySelector("[aria-hidden]");
			if (!copy) return "no copy";
			return [
				copy.scrollTop - field.scrollTop,
				copy.clientWidth - field.clientWidth,
				copy.scrollHeight - field.scrollHeight,
			].map(Math.round);
		});
	await expect.poll(off).toEqual([0, 0, 0]);
	expect(
		await messageField(page).evaluate((el) => el.scrollTop),
	).toBeGreaterThan(0);
	await messageField(page).evaluate((el) => el.scrollTo(0, 0));
	await expect.poll(off).toEqual([0, 0, 0]);
});

test("a message that was held has its references when it comes back", async ({
	page,
}) => {
	await open(page, { agent: "working" });
	await write(page, "Is @fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await page.keyboard.type("done?");
	await page.keyboard.press("Enter");
	await expect(marks(page)).toHaveCount(0);
	const panel = region(page, "agent");
	await panel.getByRole("button", { name: "Edit", exact: true }).click();
	await expect(messageField(page)).toHaveValue("Is @Figure-2 done?");
	await expect(marks(page)).toHaveText(["@Figure-2"]);
});

/** Other names than those of the pretended project: `find` is the body of what looks for them. */
/** The names are looked up by `find`, or as ever. While `held`, no answer comes: how fast a machine types does not matter then. */
const withNames = async (page: Page, find = "return theirs(typed);") => {
	await page.route("**/workspace/dev/names.ts*", async (route) => {
		const response = await route.fetch();
		const own = await response.text();
		const as = "export async function lookFor(";
		expect(own).toContain(as);
		await route.fulfill({
			response,
			body: `${own.replace(as, "async function theirs(")}
				const looks = async (typed) => {
					const after = (ms, found) => new Promise((go) => setTimeout(() => go({ found }), ms));
					const record = (name, more) => ({ id: name, kind: "record", name, ...more });
					${find}
				};
				window.names = { isHeld: false, waiting: [] };
				export async function lookFor(typed) {
					if (window.names.isHeld) await new Promise((go) => window.names.waiting.push(go));
					return looks(typed);
				}`,
		});
	});
};
type Names = { isHeld: boolean; waiting: (() => void)[] };
const held = (page: Page, isHeld: boolean) =>
	page.evaluate((isHeld) => {
		const { names } = window as unknown as { names: Names };
		names.isHeld = isHeld;
		if (!isHeld) for (const go of names.waiting.splice(0)) go();
	}, isHeld);
const referred = (page: Page) =>
	page.evaluate(() =>
		window.shellDev
			?.referred()
			?.map(({ id }) => id.replace(/^isd:\/\/[^/]*\//, "")),
	);
const spoken = (page: Page) =>
	region(page, "agent").locator('[data-slot="composer"] [aria-live="polite"]');

test("an Enter that came before the answer is neither lost nor kept", async ({
	page,
}) => {
	await withNames(page, "return { found: [] };");
	await open(page);
	const field = messageField(page);
	await held(page, true);
	await write(page, "Is @q");
	await page.evaluate(() => {
		document.body.dataset.pressed = "0";
		for (const [type, by] of [
			["keydown", 1],
			["keyup", -1],
		] as const)
			document.addEventListener(type, () => {
				const { dataset } = document.body;
				dataset.pressed = String(Number(dataset.pressed) + by);
			});
	});
	await page.keyboard.press("Enter");
	await page.waitForTimeout(200);
	await expect(field).toHaveValue("Is @q");
	await held(page, false);
	await expect(field).toHaveValue("");
	// The one that is sent on is let go again: else the next Enter would look like one that is held.
	await expect(page.locator("body")).toHaveAttribute("data-pressed", "0");
	// Whoever writes on has taken it back.
	await held(page, true);
	await page.keyboard.type("Is @someone");
	await page.keyboard.press("Enter");
	await page.keyboard.type("x");
	await page.keyboard.press("Backspace");
	await held(page, false);
	await page.waitForTimeout(300);
	await expect(field).toHaveValue("Is @someone");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("");
	// And in the next message nothing is left of one that went out by another key meanwhile.
	await held(page, true);
	await page.keyboard.type("Is @other");
	await page.keyboard.press("Enter");
	await page.keyboard.press("ControlOrMeta+Enter");
	await expect(field).toHaveValue("");
	await page.keyboard.type("Is @other");
	await held(page, false);
	await page.waitForTimeout(300);
	await expect(field).toHaveValue("Is @other");
});

test("an Enter waits for the answer to all that was typed, and not to the beginning of it", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await held(page, true);
	// One thing begins with "clo", and nothing with "clox".
	await write(page, "Is @clox");
	await page.keyboard.press("Enter");
	await held(page, false);
	await expect(messageField(page)).toHaveValue("");
	await expect(
		page.locator('[data-slot="person-message"]').last(),
	).toContainText("Is @clox");
	expect(await referred(page)).toEqual([]);
});

test("an Enter between an answer and its drawing is not lost", async ({
	page,
}) => {
	// A few turns of the promises after the answer, and before anything that the browser does next.
	await withNames(
		page,
		`await after(20);
		let then = Promise.resolve();
		for (let n = 0; n < 20; n++) then = then.then(() => {});
		if (typed === "someone") then.then(() => document.activeElement.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
		));
		return { found: [] };`,
	);
	await open(page);
	await messageField(page).focus();
	await page.keyboard.insertText("Is @someone");
	await expect(messageField(page)).toHaveValue("");
});

test("an Enter in haste behind a stretch sends the words as they are", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	const sent = page.locator('[data-slot="person-message"]');
	// Beyond the end of the record, and without an end.
	for (const [n, words] of ["@RNA-012:9000", "@RNA-012:35-"].entries()) {
		await held(page, true);
		await write(page, words);
		await page.keyboard.press("Enter");
		await held(page, false);
		await expect(messageField(page)).toHaveValue("");
		if (n === 0) await expect(sent.last()).toContainText(words);
		await page.evaluate(() => window.shellDev?.end("failed"));
	}
	await expect(sent.last()).toContainText("@RNA-012:35-");
	expect(await referred(page)).toEqual([]);
});

test("a stretch can be written as GenBank writes it", async ({ page }) => {
	await open(page);
	await write(
		page,
		"Is @RNA-012:10..25 so? @RNA-012:10.. And @RNA-012:10. Or @RNA-012:11",
	);
	// Never the first position alone where a stretch is meant.
	const all = ["@RNA-012:10..25", "@RNA-012:10", "@RNA-012:11"];
	await expect(marks(page)).toHaveText(all);
	await page.keyboard.type("... No");
	await expect(marks(page)).toHaveText(all);
	await page.keyboard.press("Enter");
	const sent = page.locator('[data-slot="person-message"]').last();
	await expect(sent.locator('[data-slot="ref-chip"]')).toHaveText([
		"RNA-001 Stem 3",
		"RNA-012:10–25",
		"RNA-012:10",
		"RNA-012:11",
	]);
	// While its end is missing the list shows that, and one point ends a sentence.
	await write(page, "Is @RNA-012:10");
	await listed(page, "RNA-012:10");
	await page.keyboard.type(".");
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.type(".");
	await expect(list(page)).toContainText("RNA-012:10–…");
	await page.keyboard.type("25");
	await listed(page, "RNA-012:10–25");
	// Only a sequence has positions.
	await write(page, "Is @Figure-2:10-25");
	await page.waitForTimeout(300);
	await expect(marks(page)).toHaveCount(0);
});

test("what is picked has the same look in the list and in the message", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @");
	const icon = (row: ReturnType<typeof rows>) =>
		row.locator("svg").first().getAttribute("class");
	for (const name of ["Figure-2", "Stem-3", "riboswitch-set"]) {
		if (name !== "Figure-2") await write(page, "Is @");
		const row = rows(page).filter({ hasText: name });
		const inList = /lucide-[a-z-]+/.exec((await icon(row)) ?? "")?.[0];
		await row.click();
		await page.keyboard.press("Enter");
		const chip = page
			.locator('[data-slot="person-message"]')
			.last()
			.locator('[data-slot="ref-chip"]')
			.filter({ hasText: name });
		await expect(chip.locator("svg").first()).toHaveClass(
			new RegExp(`${inList}\\b`),
		);
		await page.evaluate(() => window.shellDev?.end("failed"));
	}
});

test("of two names of which one begins the other the longer one can be written", async ({
	page,
}) => {
	await withNames(
		page,
		`const all = ["Sample 1", "Sample 1 treated"].map((name) => record(name));
		return after(20, all.filter(({ name }) => name.startsWith(typed.trim())));`,
	);
	await open(page);
	await write(page, "Is @Sample 1");
	await expect(marks(page)).toHaveText(["@Sample 1"]);
	await page.keyboard.type(" treated");
	await expect(marks(page)).toHaveText(["@Sample 1 treated"]);
	await page.keyboard.type(" like @Sample 1 ");
	// The sentence may end here: Enter would send, and takes no longer name.
	await page.waitForTimeout(200);
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.type("t");
	await listed(page, "Sample 1 treated");
	await page.keyboard.press("Backspace");
	await page.keyboard.press("Backspace");
	await page.keyboard.type("?");
	await expect(marks(page)).toHaveText(["@Sample 1 treated", "@Sample 1"]);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
	expect(await referred(page)).toEqual(["Sample 1 treated", "Sample 1"]);
});

test("two things of one name have words of their own, and each is what was picked", async ({
	page,
}) => {
	await withNames(
		page,
		`return after(20, [
			{ id: "artifact/1", kind: "artifact", name: "Fold" },
			{ id: "selection/1", kind: "selection", name: "Fold" },
		]);`,
	);
	await open(page);
	await write(page, "Is @f");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await page.keyboard.type("like @f");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue(
		"Is @Fold like @Selection/Fold ",
	);
	await expect(marks(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
	expect(await referred(page)).toEqual(["artifact/1", "selection/1"]);
	// The same words again for the other one, after the first is out of the text: what was picked last is meant.
	await page.keyboard.type("Is @f");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @f");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @Fold ");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
	expect(await referred(page)).toEqual(["selection/1"]);
});

test("a late answer leaves the row chosen that the person went to", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await write(page, "Is @fi");
	await listed(page, "Figure-2", "Figure-1");
	await held(page, true);
	await page.keyboard.type("g");
	await page.keyboard.press("ArrowDown");
	await expect(chosen(page)).toHaveText("Figure-1");
	// Now the answer to "fig" comes.
	await held(page, false);
	await page.waitForTimeout(300);
	await expect(chosen(page)).toHaveText("Figure-1");
	await expect(messageField(page)).toHaveAttribute(
		"aria-activedescendant",
		(await chosen(page).getAttribute("id")) ?? "none",
	);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @Figure-1 ");
});

test("a name with spaces has its dataset and its stretch like any other", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @Clone 7 of plate B:35-52");
	await expect(marks(page)).toHaveText(["@Clone 7 of plate B:35-52"]);
	await page.keyboard.type(" in @tRNA-controls/Clone 7 of plate B?");
	await expect(marks(page)).toHaveText([
		"@Clone 7 of plate B:35-52",
		"@tRNA-controls/Clone 7 of plate B",
	]);
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("@clone");
	await expect(rows(page)).toHaveCount(1);
	await page.keyboard.press("Enter");
	await page.keyboard.press("Backspace");
	await page.keyboard.type(":35-52");
	await expect(marks(page)).toHaveText(["@Clone 7 of plate B:35-52"]);
	// Changed in its middle and picked again, it stands there once.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("@clone");
	await expect(rows(page)).toHaveCount(1);
	await page.keyboard.press("Enter");
	await page.keyboard.type("?");
	for (let n = 0; n < 12; n++) await page.keyboard.press("ArrowLeft");
	await page.keyboard.press("Backspace");
	await expect(rows(page)).toHaveCount(1);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("@Clone 7 of plate B?");
});

test("whoever listens hears how many there are and what became a reference", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @fig");
	await expect(spoken(page)).toHaveText("2 to pick from");
	await page.keyboard.press("Enter");
	await expect(spoken(page)).toHaveText("@Figure-2");
	await page.keyboard.type("like @rna");
	await expect(spoken(page)).toHaveText("20 or more to pick from");
	await page.keyboard.type("-002 ");
	await expect(spoken(page)).toHaveText("@rna-002");
	await page.keyboard.type("or @qqq");
	await expect(spoken(page)).toHaveText("");
	// So it is where the answer was there before the person went on.
	await page.keyboard.type(" or @rna-003");
	await expect(rows(page)).toHaveCount(1);
	await expect(marks(page)).toHaveCount(3);
	await page.keyboard.type(" ");
	await expect(spoken(page)).toHaveText("@rna-003");
});

test("a message takes along what stands in it, and the next one begins with nothing", async ({
	page,
}) => {
	await withNames(page);
	await open(page, { agent: "working" });
	await write(page, "Is @fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await page.keyboard.type("like @Figure-1 or @Stem-3?");
	await expect(marks(page)).toHaveCount(3);
	for (let n = 0; n < 12; n++) await page.keyboard.press("Backspace");
	await expect(marks(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
	// A second one joins the one that is held.
	await page.keyboard.type("And @Experiment-004?");
	await expect(marks(page)).toHaveCount(1);
	await page.keyboard.press("Enter");
	const waits = page.locator('[data-slot="person-message"]').last();
	await expect(waits.locator('[data-slot="ref-chip"]')).toHaveText([
		"RNA-001 Stem 3",
		"Figure-2",
		"Figure-1",
		"Experiment-004",
	]);
	// What was picked for that one is no reference in this one, before it is looked for.
	await held(page, true);
	await paste(page, "Is @Figure-2");
	await expect(messageField(page)).toHaveValue("Is @Figure-2");
	await page.waitForTimeout(200);
	await expect(marks(page)).toHaveCount(0);
	expect(await referred(page)).toEqual([
		"artifact/2",
		"artifact/1",
		"experiment/4",
	]);
});

test("the list goes with the focus, and Escape closes nothing but the list", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	// The key goes no further than the list, also where that has not opened yet.
	await page.evaluate(() => {
		document.addEventListener("keydown", (event) => {
			if (event.key === "Escape")
				document.body.dataset.escaped = String(event.defaultPrevented);
		});
	});
	await held(page, true);
	await write(page, "Is @fi");
	await page.keyboard.press("Escape");
	await expect(page.locator("body")).toHaveAttribute("data-escaped", "true");
	await held(page, false);
	await page.waitForTimeout(300);
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.type(" @fi");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("Escape");
	await expect(page.locator("body")).toHaveAttribute("data-escaped", "true");
	await page.keyboard.type(" @fi");
	await expect(rows(page)).toHaveCount(2);
	await region(page, "agent")
		.getByRole("button", { name: "Attach", exact: true })
		.focus();
	await expect(list(page)).toHaveCount(0);
	// The caret that walks into a name opens nothing.
	await messageField(page).focus();
	await page.keyboard.press("End");
	await page.keyboard.press("ArrowLeft");
	await page.waitForTimeout(300);
	await expect(list(page)).toHaveCount(0);
	await held(page, true);
	// "Attach" takes its "@" along, also where the list had not come yet.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is");
	await region(page, "agent")
		.getByRole("button", { name: "Attach", exact: true })
		.click();
	await page.getByRole("menuitem", { name: "From the project…" }).click();
	await expect(messageField(page)).toHaveValue("Is @");
	await expect(list(page)).toHaveCount(0);
	await page.getByLabel("Stand-in editor").focus();
	await expect(messageField(page)).toHaveValue("Is");
	await messageField(page).focus();
	// Gone before the answer came, the person is not called back.
	await page.keyboard.press("End");
	await page.keyboard.type(" @fi");
	await page.keyboard.press("Shift+Tab");
	await expect(messageField(page)).not.toBeFocused();
	await held(page, false);
	await page.waitForTimeout(300);
	await expect(list(page)).toHaveCount(0);
});

test("a name whose answer comes after its message went is none of the next one", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await held(page, true);
	await write(page, "Is @Figure-2");
	await page.keyboard.press("ControlOrMeta+Enter");
	await expect(messageField(page)).toHaveValue("");
	await held(page, false);
	await page.waitForTimeout(300);
	await held(page, true);
	await paste(page, "Is @Figure-2");
	await expect(messageField(page)).toHaveValue("Is @Figure-2");
	await page.waitForTimeout(200);
	await expect(marks(page)).toHaveCount(0);
});

test("the list goes when the caret walks on, and with the message", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @fig");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("ArrowLeft");
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.press("End");
	await page.keyboard.type("u");
	await expect(rows(page)).toHaveCount(2);
	await page.keyboard.press("ControlOrMeta+Enter");
	await expect(messageField(page)).toHaveValue("");
	await expect(list(page)).toHaveCount(0);
});

test("with forced colours the text, its selection and the hint keep the system's colours", async ({
	page,
}) => {
	for (const colorScheme of ["light", "dark"] as const) {
		await page.emulateMedia({ forcedColors: "active", colorScheme });
		await open(page);
		const colours = await messageField(page).evaluate((el) => {
			const probe = document.createElement("i");
			document.body.append(probe);
			const system = (name: string) => {
				probe.style.cssText = `forced-color-adjust: none; color: ${name}`;
				return getComputedStyle(probe).color;
			};
			const is = {
				text: getComputedStyle(el).color,
				hint: getComputedStyle(el, "::placeholder").color,
				selected: getComputedStyle(el, "::selection").color,
				ground: getComputedStyle(el, "::selection").backgroundColor,
			};
			const should = {
				text: system("CanvasText"),
				hint: system("GrayText"),
				selected: system("HighlightText"),
				ground: system("Highlight"),
			};
			probe.remove();
			return { is, should, own: getComputedStyle(el).forcedColorAdjust };
		});
		expect(colours.is).toEqual(colours.should);
		// Else the letters have a ground of their own, over the marks.
		expect(colours.own).toBe("none");
	}
});

test("where nothing takes references along, @ is a letter like any other", async ({
	page,
}) => {
	await openShell(page, { ...WIDE, service: "steer" });
	await write(page, "Is @Figure-2");
	await page.waitForTimeout(300);
	await expect(list(page)).toHaveCount(0);
	await expect(marks(page)).toHaveCount(0);
});
