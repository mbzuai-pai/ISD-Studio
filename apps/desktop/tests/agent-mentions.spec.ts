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

test("what is pasted opens nothing and is no reference", async ({ page }) => {
	await open(page);
	await messageField(page).focus();
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.evaluate(() => navigator.clipboard.writeText("Is @Figure-2"));
	await page.keyboard.press("ControlOrMeta+v");
	await expect(messageField(page)).toHaveValue("Is @Figure-2");
	await page.waitForTimeout(200);
	await expect(list(page)).toHaveCount(0);
	await expect(marks(page)).toHaveCount(0);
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
<<<<<<< origin/main
	expect(await off()).toEqual([0, 0, 0]);
=======
	await expect.poll(off).toEqual([0, 0, 0]);
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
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
<<<<<<< origin/main
	page.evaluate(() => window.shellDev?.referred()?.map(({ id }) => id));
=======
	page.evaluate(() =>
		window.shellDev
			?.referred()
			?.map(({ id }) => id.replace(/^isd:\/\/[^/]*\//, "")),
	);
>>>>>>> 93b63ef216ccdb0a2df269357e820b505a03b378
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
		"Is @RNA-012:10..25 so? @RNA-012:10.. And @RNA-012:10. Or @RNA-012:11... No",
	);
	// Never the first position alone where a stretch is meant.
	await expect(marks(page)).toHaveText([
		"@RNA-012:10..25",
		"@RNA-012:10",
		"@RNA-012:11",
	]);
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
	const held = page.locator('[data-slot="person-message"]').last();
	await expect(held.locator('[data-slot="ref-chip"]')).toHaveText([
		"RNA-001 Stem 3",
		"Figure-2",
		"Figure-1",
		"Experiment-004",
	]);
	// What was picked for that one is no reference in this one.
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.evaluate(() => navigator.clipboard.writeText("Is @Figure-2"));
	await page.keyboard.press("ControlOrMeta+v");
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
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.evaluate(() => navigator.clipboard.writeText("Is @Figure-2"));
	await held(page, true);
	await write(page, "Is @Figure-2");
	await page.keyboard.press("ControlOrMeta+Enter");
	await expect(messageField(page)).toHaveValue("");
	await held(page, false);
	await page.waitForTimeout(300);
	await page.keyboard.press("ControlOrMeta+v");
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
