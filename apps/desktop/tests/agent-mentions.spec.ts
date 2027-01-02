// References in the message box: "@" (docs/design/workspace-interaction.md, section 2, rule 6). A list stands on the box while the caret
// stays in the text, a pick makes a reference and so does a whole name, and it lives and goes with
// its words.
import { expect, type Page, test } from "@playwright/test";
import {
	DEV,
	layoutKey,
	messageField,
	openShell,
	region,
	routeModule,
} from "./shell-page";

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
/** The key that opens the list, as it is shown and as it is said. */
const [KEY, SPOKEN_KEY] =
	process.platform === "darwin"
		? ["⌥↓", "Option Down Arrow"]
		: ["Alt+↓", "Alt Down Arrow"];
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
	// And where the name goes on with the same word.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type(" 7 of them");
	await page.keyboard.press("Home");
	await page.keyboard.type("@Clo");
	await expect(chosen(page)).toHaveText("Clone 7 of plate B");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("@Clone 7 of plate B 7 of them");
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
	await expect(rows(page)).toHaveCount(7);
	await expect(chosen(page)).toHaveText("RNA-010");
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @Figure-2 long?");
});

for (const [text, half, letter, becomes] of [
	[
		"Is @Clone 7 of plate B or @RNA-0 B cells",
		"@RNA-0",
		"1",
		"@RNA-010 B cells",
	],
	[
		"Does @Clone 7 of plate B grow like @Figur B cells",
		"@Figur",
		"e",
		"@Figure-2 B cells",
	],
	[
		"Is @Clone 7 of plate B or @Figur plate B",
		"@Figur",
		"e",
		"@Figure-2 plate B",
	],
	["Is @RNA-012:35-52 or @Figur :35-52", "@Figur", "e", "@Figure-2 :35-52"],
])
	test(`a word that another reference ends with is of the sentence: ${text}`, async ({
		page,
	}) => {
		await open(page);
		await paste(page, text);
		await expect(marks(page)).toHaveCount(1);
		await select(page, text.indexOf(half) + half.length);
		await page.keyboard.type(letter);
		await expect(chosen(page)).toHaveText(/RNA-010|Figure-2/);
		await expect(async () => {
			await page.keyboard.press("Enter");
			await expect(messageField(page)).toHaveValue(
				`${text.slice(0, text.indexOf(half))}${becomes}`,
				{ timeout: 500 },
			);
		}).toPass();
	});

const BY_WORD =
	process.platform === "darwin" ? "Alt+Backspace" : "Control+Backspace";
/** As fast as a person writes: what is whole is known before the next letter. */
const AS_WRITTEN = { delay: 110 };
for (const [first, half, letter, name, its] of [
	[
		"Was @Sample 1 treated twice?",
		"Was @Prob| treated",
		"e",
		"Probe 012",
		"Was @Probe 012 treated",
	],
	[
		"Is @Clone 7 of plate B ok?",
		"Is @Figur| plate B",
		"e",
		"Figure-2",
		"Is @Figure-2 plate B",
	],
	[
		"Is @Clone 7 of plate B ok?",
		"Is @RNA-0| B",
		"1",
		"RNA-010",
		"Is @RNA-010 B",
	],
] as const)
	for (const how of ["sent", "written over", "taken away"] as const)
		test(`a reference that was ${how} takes nothing of what is written next: ${half}`, async ({
			page,
		}) => {
			await withNames(
				page,
				`const all = ["Sample 1 treated", "Clone 7 of plate B", "Probe 012", "RNA-010", "Figure-2"].map((name) => record(name));
				return { found: all.filter(({ name }) => name.toLowerCase().startsWith(typed.toLowerCase())) };`,
			);
			await open(page);
			const field = messageField(page);
			await field.click();
			await page.keyboard.type(first, AS_WRITTEN);
			await expect(marks(page)).toHaveCount(1);
			if (how === "sent") await page.keyboard.press("Enter");
			else if (how === "written over")
				await page.keyboard.press("ControlOrMeta+a");
			else for (const _ of first) await page.keyboard.press("Backspace");
			if (how !== "written over") await expect(field).toHaveValue("");
			await page.keyboard.type(half.replace("|", ""), AS_WRITTEN);
			await select(page, half.indexOf("|"));
			await page.keyboard.type(letter);
			await expect(chosen(page)).toHaveText(name);
			await expect(async () => {
				await page.keyboard.press("Enter");
				await expect(field).toHaveValue(its, { timeout: 500 });
			}).toPass();
		});

test("a reference that is changed takes nothing of the draft of another session", async ({
	page,
}) => {
	await page.goto("/?shell&service=sessions&has=3&refers=ready");
	// It has another name for each agent.
	const field = page.locator('[data-slot="message-field"]');
	const goesTo = (name: RegExp) => page.getByRole("button", { name }).click();
	await goesTo(/^Is this stem conserved/);
	await field.click();
	await paste(page, "@Figur plate B");
	await expect(left(page)).toHaveCount(1);
	await goesTo(/^Why did job 14 fail/);
	await expect(field).toHaveValue("");
	await field.click();
	await page.keyboard.type("@Clone 7 of plate B", AS_WRITTEN);
	await expect(marks(page)).toHaveCount(1);
	await field.evaluate((el: HTMLTextAreaElement) => {
		el.setSelectionRange(6, 6);
	});
	await page.keyboard.press("Backspace");
	await expect(field).toHaveValue("@Clon 7 of plate B");
	await goesTo(/^Is this stem conserved/);
	await expect(field).toHaveValue("@Figur plate B");
	await field.focus();
	await select(page, "@Figur".length);
	await page.keyboard.type("e");
	await expect(chosen(page)).toHaveText("Figure-2");
	await expect(async () => {
		await page.keyboard.press("Enter");
		await expect(field).toHaveValue("@Figure-2 plate B", { timeout: 500 });
	}).toPass();
});

test("what is picked further on takes no word from behind a reference that is changed", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	const picks = async (value: string) => {
		await expect(chosen(page)).toHaveText(/RNA-010|Figure-2/);
		await expect(async () => {
			await page.keyboard.press("Enter");
			await expect(field).toHaveValue(value, { timeout: 500 });
		}).toPass();
	};
	await field.click();
	await page.keyboard.type(
		"Is @Clone 7 of plate B so or is @Clone 7 plate B not",
		AS_WRITTEN,
	);
	await expect(marks(page)).toHaveCount(1);
	await select(page, "Is @Clone".length);
	await page.keyboard.press("Backspace");
	await page.keyboard.press("Escape");
	await expect(left(page)).toHaveCount(2);
	await goTo(page, 1);
	await why(page).click();
	await expect(field).toHaveValue(
		"Is @Clon 7 of plate B so or is @Clone 7 of plate B not",
	);
	await select(page, "Is @Clon 7 of".length);
	for (const _ of "Clon 7 of") await page.keyboard.press("Backspace");
	await page.keyboard.type("RNA-01", AS_WRITTEN);
	await picks("Is @RNA-010 plate B so or is @Clone 7 of plate B not");
	// And so it is with "Attach", which writes its "@" itself.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @Clone 7 of plate B so good or not", AS_WRITTEN);
	await expect(marks(page)).toHaveCount(1);
	await select(page, "Is @".length);
	await page.keyboard.press("Delete");
	await page.keyboard.press("Escape");
	await page.keyboard.press("ControlOrMeta+End");
	await select(page, "Is @lone 7 of plate B so good or not".length);
	await region(page, "agent")
		.getByRole("button", { name: "Attach", exact: true })
		.click();
	await page.getByRole("menuitem", { name: "From the project…" }).click();
	await rows(page).filter({ hasText: "Figure-1" }).click();
	await expect(field).toHaveValue(
		"Is @lone 7 of plate B so good or not @Figure-1 ",
	);
	await select(page, "Is @".length, "Is @lone 7 of plate".length);
	await page.keyboard.type("Fi", AS_WRITTEN);
	await picks("Is @Figure-2 B so good or not @Figure-1 ");
});

const SAMPLES = `const all = [record("Sample 1 treated"), record("Sample 120"), record("Sample 121")];
	return { found: all.filter(({ name }) => name.toLowerCase().startsWith(typed.toLowerCase())) };`;
for (const [before, from, to, goes, writes] of [
	["Was @Sample 130 treated twice", 15, 15, 2, "2"],
	["Was @Sample 19 treated twice", 14, 14, 1, "2"],
	["Was @RNA-99 treated twice", 11, 11, 6, "Sample 12"],
	["Was it treated twice", 4, 6, 0, "@Sample 12"],
] as const)
	test(`a name that is whole for a moment takes nothing of the sentence: ${before}`, async ({
		page,
	}) => {
		await withNames(page, SAMPLES);
		await open(page);
		const field = messageField(page);
		await field.click();
		await page.keyboard.type(before, AS_WRITTEN);
		await select(page, from, to);
		for (let n = 0; n < goes; n++)
			await page.keyboard.press("Backspace", AS_WRITTEN);
		await page.keyboard.type(writes, AS_WRITTEN);
		await expect(rows(page)).toHaveText(["Sample 120", "Sample 121"]);
		await rows(page).filter({ hasText: "Sample 120" }).click();
		await expect(field).toHaveValue("Was @Sample 120 treated twice");
	});

test("nor does one whose stretch is selected again by an undo", async ({
	page,
}) => {
	await withNames(page, SAMPLES);
	await open(page);
	const field = messageField(page);
	await field.click();
	await page.keyboard.type("Was @Sample 19 treated twice", AS_WRITTEN);
	await select(page, "Was @Sample 19".length);
	await page.keyboard.press("Backspace");
	await expect(marks(page)).toHaveText("@Sample 1 treated");
	await page.keyboard.press("Shift+ArrowLeft");
	await page.keyboard.type("3");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(field).toHaveValue("Was @Sample 1 treated twice");
	await page.keyboard.type("12", AS_WRITTEN);
	await rows(page).filter({ hasText: "Sample 120" }).click();
	await expect(field).toHaveValue("Was @Sample 120 treated twice");
});

for (const [how, goes] of [
	["letter by letter", { press: "Backspace", times: 11 }],
	["word by word", { press: BY_WORD, times: 4 }],
	["with what is written over it", undefined],
	['and "Attach" writes another one', { press: "Backspace", times: 11 }],
] as const)
	test(`what stood behind a reference is the sentence's once its "@" has gone, ${how}`, async ({
		page,
	}) => {
		await open(page);
		const field = messageField(page);
		await field.click();
		await page.keyboard.type("Is @Clone 7 of plate B so good", AS_WRITTEN);
		await expect(marks(page)).toHaveCount(1);
		if (goes) {
			await select(page, "Is @Clone 7 of".length);
			for (let n = 0; n < goes.times; n++)
				await page.keyboard.press(goes.press);
			await expect(field).toHaveValue("Is  plate B so good");
		} else {
			await select(page, "Is @Clone".length);
			await page.keyboard.press("Backspace");
			await select(page, "Is ".length, "Is @Clon 7 of".length);
		}
		if (how.includes("Attach")) {
			await region(page, "agent")
				.getByRole("button", { name: "Attach", exact: true })
				.click();
			await page.getByRole("menuitem", { name: "From the project…" }).click();
			await expect(rows(page).first()).toBeVisible();
		} else await page.keyboard.type("@");
		await page.keyboard.type("Figur", AS_WRITTEN);
		await expect(field).toHaveValue("Is @Figur plate B so good");
		// They go away, and come back to it.
		await page.getByLabel("Stand-in editor").click();
		await expect(left(page)).toHaveCount(1);
		await field.focus();
		await select(page, "Is @Figur".length);
		await page.keyboard.type("e");
		await rows(page).filter({ hasText: "Figure-2" }).click();
		await expect(field).toHaveValue("Is @Figure-2 plate B so good");
	});

test("words that made a reference whole are the sentence's again after an undo", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	await field.click();
	await page.keyboard.type("Is @ plate B so good", AS_WRITTEN);
	await select(page, "Is @".length);
	await paste(page, "Clone 7 of");
	await expect(marks(page)).toHaveText("@Clone 7 of plate B");
	// They go away, and come back to change it.
	await page.getByLabel("Stand-in editor").click();
	await field.focus();
	await select(page, "Is @Clone 7".length);
	await page.keyboard.press("Backspace");
	await page.keyboard.press("ControlOrMeta+z");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(field).toHaveValue("Is @ plate B so good");
	await page.keyboard.type("Stem", AS_WRITTEN);
	await rows(page).filter({ hasText: "Stem-3" }).click();
	await expect(field).toHaveValue("Is @Stem-3 plate B so good");
});

test("what stood behind a reference is the sentence's once another one is whole there", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	await field.click();
	await page.keyboard.type("Is @Clone 7 of plate B so good", AS_WRITTEN);
	await expect(marks(page)).toHaveCount(1);
	await select(page, "Is @Clone 7".length);
	for (const _ of "Clone 7") await page.keyboard.press("Backspace");
	await page.keyboard.type("Figure-2", AS_WRITTEN);
	await expect(marks(page)).toHaveText("@Figure-2");
	await page.getByLabel("Stand-in editor").click();
	await field.focus();
	await select(page, "Is @".length, "Is @Figure-2 of".length);
	await page.keyboard.type("Stem", AS_WRITTEN);
	await expect(chosen(page)).toHaveText("Stem-3");
	await rows(page).filter({ hasText: "Stem-3" }).click();
	await expect(field).toHaveValue("Is @Stem-3 plate B so good");
});

test("an undo gives the sentence its words back, and no pick takes them", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	await field.click();
	await page.keyboard.type("Is @Figur plate B so good", AS_WRITTEN);
	await page.keyboard.press("Escape");
	await select(page, "Is @".length, "Is @Figur plate B".length);
	await paste(page, "Clone 7 of plate B");
	await expect(marks(page)).toHaveCount(1);
	await select(page, "Is @Clone".length);
	await page.keyboard.press("Backspace");
	await page.keyboard.press("ControlOrMeta+z");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(field).toHaveValue("Is @Figur plate B so good");
	await select(page, "Is @Figur".length);
	await page.keyboard.type("e");
	await rows(page).filter({ hasText: "Figure-2" }).click();
	await expect(field).toHaveValue("Is @Figure-2 plate B so good");
});

test("a reference that was written letter by letter gives its whole end to a pick", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	const picks = async (name: string, value: string) => {
		await expect(chosen(page)).toHaveText(name);
		await expect(async () => {
			await page.keyboard.press("Enter");
			await expect(field).toHaveValue(value, { timeout: 500 });
		}).toPass();
	};
	await field.click();
	await page.keyboard.type("Is @Clone 7 of plate B or not so good", AS_WRITTEN);
	await expect(marks(page)).toHaveCount(1);
	await select(page, "Is @Clone".length);
	for (let n = 0; n < 5; n++) await page.keyboard.press("Backspace");
	await page.keyboard.type("Fi", AS_WRITTEN);
	await picks("Figure-2", "Is @Figure-2 or not so good");
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @RNA-012:35-52 long", AS_WRITTEN);
	await expect(marks(page)).toHaveText(["@RNA-012:35-52"]);
	await select(page, "Is @RNA-012".length);
	await page.keyboard.press("Backspace");
	await picks("RNA-010", "Is @RNA-010 long");
	// At the end of the message as well.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @Clone 7 of plate B", AS_WRITTEN);
	await expect(marks(page)).toHaveCount(1);
	await select(page, 4, "Is @Clone".length);
	await page.keyboard.type("Fi", AS_WRITTEN);
	await picks("Figure-2", "Is @Figure-2 ");
});

test("of a reference that is changed its end goes with a pick, and what stands behind it stays", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	const text = "Is @Clone 7 of plate B B cells";
	// In more than one step, and after the caret was elsewhere.
	await paste(page, text);
	await expect(marks(page)).toHaveText(["@Clone 7 of plate B"]);
	await select(page, "Is @Clone".length);
	await page.keyboard.press("Backspace");
	await page.keyboard.press("Backspace");
	await expect(chosen(page)).toHaveText("Clone 7 of plate B");
	await select(page, text.length - 4);
	await page.keyboard.press("ArrowRight");
	await select(page, "Is @Clo".length);
	await page.keyboard.type("n");
	await expect(chosen(page)).toHaveText("Clone 7 of plate B");
	await expect(async () => {
		await page.keyboard.press("Enter");
		await expect(field).toHaveValue(text, { timeout: 500 });
	}).toPass();
	await expect(marks(page)).toHaveText(["@Clone 7 of plate B"]);
	const picks = async (name: string, value: string) => {
		await expect(chosen(page)).toHaveText(name);
		await expect(async () => {
			await page.keyboard.press("Enter");
			await expect(field).toHaveValue(value, { timeout: 500 });
		}).toPass();
	};
	const anew = async (upTo: string) => {
		await page.keyboard.press("ControlOrMeta+a");
		await paste(page, text);
		await expect(marks(page)).toHaveText(["@Clone 7 of plate B"]);
		await select(page, upTo.length);
	};
	// Something else takes the place of all of it.
	await anew("Is @Clone");
	for (let n = 0; n < 5; n++) await page.keyboard.press("Backspace");
	await page.keyboard.type("Fi");
	await picks("Figure-2", "Is @Figure-2 B cells");
	// Without its "B" it is whole again with that of the sentence.
	await anew("Is @Clone 7 of plate B");
	for (let n = 0; n < 18; n++) await page.keyboard.press("Backspace");
	await page.keyboard.type("Fi");
	await picks("Figure-2", "Is @Figure-2 B cells");
	// They have gone on behind it, and come back.
	await anew("Is @Clone 7 of plate B");
	for (let n = 0; n < 18; n++) await page.keyboard.press("Backspace");
	await page.keyboard.type("F");
	await select(page, "Is @F B cel".length);
	await page.keyboard.type("!!");
	await select(page, "Is @F".length);
	await page.keyboard.type("i");
	await picks("Figure-2", "Is @Figure-2 B cel!!ls");
	// What they have written in its place is no end of it, whatever the words are.
	await anew("Is @Clone 7 of plate B");
	for (let n = 0; n < 18; n++) await page.keyboard.press("Backspace");
	await page.keyboard.type("Figur plate B", AS_WRITTEN);
	await select(page, "Is @Figur".length);
	await page.keyboard.type("e");
	await picks("Figure-2", "Is @Figure-2 plate B B cells");
	// An undo changes more than it: what was written behind it goes too.
	await anew(text);
	await page.keyboard.type("!!", AS_WRITTEN);
	await select(page, "Is @Clone".length);
	await page.keyboard.press("Backspace");
	await expect(marks(page)).toHaveCount(0);
	for (let n = 0; n < 9 && (await field.inputValue()) !== text; n++)
		await page.keyboard.press("ControlOrMeta+z");
	await expect(field).toHaveValue(text);
	await select(page, "Is @Clone".length);
	for (let n = 0; n < 5; n++) await page.keyboard.press("Backspace");
	await page.keyboard.type("Fi");
	await picks("Figure-2", "Is @Figure-2 B cells");
	// A whole name that is written there takes nothing, and can be changed again.
	await anew("Is @Clone");
	for (let n = 0; n < 5; n++) await page.keyboard.press("Backspace");
	await page.keyboard.type("RNA-012:35-52");
	await expect(marks(page)).toHaveText(["@RNA-012:35-52"]);
	await select(page, "Is @RNA-012".length);
	await page.keyboard.press("Backspace");
	await picks("RNA-010", "Is @RNA-010 7 of plate B B cells");
	// Another name is put into it.
	await anew("Is @Clone");
	await page.keyboard.type(" or @Figur");
	await select(page, 1);
	await page.keyboard.press("ArrowRight");
	await select(page, "Is @Clone or @Figur".length);
	await page.keyboard.type("e");
	await picks("Figure-2", "Is @Clone or @Figure-2 7 of plate B B cells");
	// Of two the one counts that is changed now.
	const two = "Is @RNA-012:35-52 or @Clone 7 of plate B so";
	await page.keyboard.press("ControlOrMeta+a");
	await paste(page, two);
	await expect(marks(page)).toHaveCount(2);
	await select(page, "Is @RNA-012:35-52 or @Clone".length);
	await page.keyboard.type("x");
	await page.keyboard.press("Backspace");
	await select(page, "Is @RNA-012".length);
	await page.keyboard.press("Backspace");
	await page.keyboard.press("Backspace");
	await expect(rows(page).first()).toBeVisible();
	await page.keyboard.type("1");
	await picks("RNA-010", "Is @RNA-010 or @Clone 7 of plate B so");
	// Another one was there before, and is no part of what is written in its place.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @Figur B cells");
	await select(page, "Is @Figur".length);
	await page.keyboard.type("e");
	await expect(chosen(page)).toHaveText("Figure-2");
	await expect(async () => {
		await page.keyboard.press("Enter");
		await expect(field).toHaveValue("Is @Figure-2 B cells", { timeout: 500 });
	}).toPass();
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
	const said = "Did you mean Figure-2?";
	await expect(why(page)).toHaveCount(0);
	await expect(spoken(page)).toHaveText(`${said} ${SPOKEN_KEY} to choose`);
	await expect(spoken(page)).toHaveAttribute("aria-live", "polite");
	await page.keyboard.type(" the newest?");
	await expect(left(page)).toHaveText(["@Figre-2"]);
	await expect(marks(page)).toHaveCount(0);
	// The caret comes to it, and goes on.
	for (let n = 0; n < 11; n++) await page.keyboard.press("ArrowLeft");
	await page.waitForTimeout(150);
	await expect(why(page)).toHaveCount(0);
	for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowLeft");
	await expect(why(page)).toHaveText(`Figure-2?${KEY}`);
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
		"@RNA-001 or @RNA-012:60-90 or @RNA-01 or @RNA-012:80 or @RNA-012:35- or @Clone 7 of it or @RNA-012:52-35 or @RNA-012:0 or @Figure-2:7",
	);
	await expect(left(page)).toHaveText([
		"@RNA-001",
		"@RNA-012:60-90",
		"@RNA-01",
		"@RNA-012:80",
		"@RNA-012:35-",
		"@Clone 7",
		"@RNA-012:52-35",
		"@RNA-012:0",
		"@Figure-2:7",
	]);
	for (const [n, words] of [
		`2 things here are called “RNA-001”${KEY}`,
		"“RNA-012” ends at 72",
		`RNA-001?${KEY}`,
		"“RNA-012” ends at 72",
		"“RNA-012:35-” has no end yet",
		`Clone 7 of plate B?${KEY}`,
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
	const end = "“RNA-012” ends at 72";
	await expect(spoken(page)).toHaveText(end);
	expect(await all()).not.toContain("@RNA-012");
	// One that goes on after a slip hears of it too, and not of every letter.
	const slip = "No RNA-04567 in this project";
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
		/^2 things here are called “RNA-001”\. .*No RNA-501 in this project\. And 2 more\. \S+ .*Arrow to choose$/,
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
	await expect(spoken(page)).toContainText("No Eps");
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

test("of several names the one shows whose reason or list is there", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @RNA-13 or @Figrue-1 so");
	await expect(left(page)).toHaveText(["@RNA-13", "@Figrue-1"]);
	const on = page.locator('[data-slot="mention-left"][data-on]:visible');
	await expect(on).toHaveCount(0);
	await select(page, "Is @RNA".length);
	await page.keyboard.press("ArrowRight");
	await expect(why(page)).toContainText("RNA-013");
	await expect(on).toHaveText(["@RNA-13"]);
	await page.keyboard.press("Alt+ArrowDown");
	await expect(list(page)).toBeVisible();
	await expect(on).toHaveText(["@RNA-13"]);
	await expect(left(page)).toHaveCount(2);
	await page.keyboard.press("Enter");
	await expect(left(page)).toHaveText(["@Figrue-1"]);
	await expect(on).toHaveCount(0);
	// Of a name that is typed under its list there is none.
	await page.keyboard.press("End");
	await page.keyboard.type(" @RNA-0");
	await expect(list(page)).toBeVisible();
	await expect(left(page)).toHaveText(["@Figrue-1"]);
});

test("the reason covers nothing that was written, and is reached over other names", async ({
	page,
}) => {
	await open(page);
	await paste(page, "The first line of it is here,\nand then @Figrue-1 so");
	await expect(left(page)).toHaveCount(1);
	const box = await page
		.locator('[data-slot="composer"]:visible')
		.boundingBox();
	const top = box?.y ?? 0;
	await select(page, "The first line of it is here,\nand then @Fig".length);
	await page.keyboard.press("ArrowRight");
	await expect(why(page)).toBeVisible();
	const tip = await why(page).boundingBox();
	expect((tip?.y ?? 0) + (tip?.height ?? 0)).toBeLessThanOrEqual(top);
	const sign = await left(page).boundingBox();
	expect(Math.abs((tip?.x ?? 0) - (sign?.x ?? 0))).toBeLessThan(3);
	// For the pointer it stands there too, and stays while it goes there.
	await select(page, 0);
	await page.keyboard.press("ArrowRight");
	await expect(why(page)).toHaveCount(0);
	await page.mouse.move((sign?.x ?? 0) + 20, (sign?.y ?? 0) + 8);
	await expect(why(page)).toBeVisible();
	expect(await why(page).boundingBox()).toEqual(tip);
	await page.mouse.move((tip?.x ?? 0) + 20, (tip?.y ?? 0) + 8, { steps: 6 });
	await page.waitForTimeout(700);
	await expect(why(page)).toBeVisible();
	// One press takes what it names.
	await why(page).click();
	await expect(messageField(page)).toHaveValue(
		"The first line of it is here,\nand then @Figure-1 so",
	);
	await expect(list(page)).toHaveCount(0);
	await expect(why(page)).toHaveCount(0);
	await expect(marks(page)).toHaveText(["@Figure-1"]);
	await expect(spoken(page)).toHaveText("@Figure-1");
	// They write on where they were, and an undo takes it back.
	await page.keyboard.type("x");
	await expect(messageField(page)).toHaveValue(/^Txhe first/);
	await page.keyboard.press("Backspace");
	await page.keyboard.press("ControlOrMeta+z");
	await page.keyboard.press("ControlOrMeta+z");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(messageField(page)).toHaveValue(/@Figrue-1 so$/);
});

test("the way to a reason leads over another name, and away from it the reason goes", async ({
	page,
}) => {
	await open(page);
	await paste(page, "So @RNA-9999 is\nor @RNA-13 is it");
	await expect(left(page)).toHaveCount(2);
	const { x } = await goTo(page, 1);
	await expect(why(page)).toHaveText(`RNA-013?${KEY}`);
	const first = await left(page).first().boundingBox();
	await page.mouse.move(x, (first?.y ?? 0) + 8, { steps: 3 });
	await page.waitForTimeout(100);
	await expect(why(page)).toHaveText(`RNA-013?${KEY}`);
	const tip = await why(page).boundingBox();
	await page.mouse.move(x, (tip?.y ?? 0) + 8, { steps: 3 });
	await page.waitForTimeout(700);
	await expect(why(page)).toHaveText(`RNA-013?${KEY}`);
	await page.mouse.move(x, 100, { steps: 3 });
	await expect(why(page)).toHaveCount(0);
	// Also while the pointer still moves, but not to it.
	const from = await goTo(page, 1);
	await expect(why(page)).toHaveText(`RNA-013?${KEY}`);
	for (let n = 1; n <= 9; n++) {
		await page.mouse.move(from.x + n * 8, from.y + 14 + n * 3);
		await page.waitForTimeout(100);
	}
	await expect(why(page)).toHaveCount(0, { timeout: 100 });
	// Whoever marks text with it asks for no reason.
	await page.mouse.move(x - 40, (first?.y ?? 0) + 8);
	await page.mouse.down();
	await goTo(page, 1);
	await page.waitForTimeout(500);
	await expect(why(page)).toHaveCount(0);
	await page.mouse.up();
	await page.mouse.move(x, 100);
	// Where the pointer rests on the other one, that is told.
	await goTo(page, 1);
	await expect(why(page)).toHaveText(`RNA-013?${KEY}`);
	await goTo(page, 0);
	await expect(why(page)).toHaveText("Not in this project");
});

test("a press on the reason is on nothing that lies under it, and the second of two neither", async ({
	page,
}) => {
	await open(page);
	await paste(page, "All @RNA-9999 or @RNA-13 is it");
	await expect(left(page)).toHaveCount(2);
	const under = page.getByRole("button", { name: /^All it can do/ });
	await expect(under).toHaveAttribute("aria-expanded", "false");
	const box = await under.boundingBox();
	await goTo(page, 0);
	await expect(why(page)).toHaveText("Not in this project");
	const tip = await why(page).boundingBox();
	const [x, y] = [(tip?.x ?? 0) + 30, (tip?.y ?? 0) + 2];
	// It lies over the button.
	expect(y).toBeLessThan((box?.y ?? 0) + (box?.height ?? 0));
	expect(x).toBeLessThan((box?.x ?? 0) + (box?.width ?? 0));
	await page.mouse.move(x, y, { steps: 4 });
	await page.mouse.click(x, y);
	await expect(why(page)).toBeVisible();
	await expect(under).toHaveAttribute("aria-expanded", "false");
	await expect(messageField(page)).toBeFocused();
	await goTo(page, 1);
	await expect(why(page)).toHaveText(`RNA-013?${KEY}`);
	const other = await why(page).boundingBox();
	const at = [(other?.x ?? 0) + 8, (other?.y ?? 0) + 2] as const;
	await page.mouse.move(...at, { steps: 4 });
	await page.mouse.dblclick(...at);
	await expect(messageField(page)).toHaveValue(
		"All @RNA-9999 or @RNA-013 is it",
	);
	await expect(under).toHaveAttribute("aria-expanded", "false");
	await expect(messageField(page)).toBeFocused();
	expect(await page.evaluate(() => `${window.getSelection()}`)).toBe("");
	// Later the place is as before.
	await page.waitForTimeout(600);
	await under.click();
	await expect(under).toHaveAttribute("aria-expanded", "true");
});

/** What reaches the button that lies there. It answers nothing. */
const reaches = async (page: Page, [x, y]: readonly [number, number]) => {
	await page.evaluate(
		([x, y]) => {
			const under = document.elementFromPoint(x, y)?.closest("button");
			if (!under) throw new Error("no button lies there");
			const pressed: string[] = [];
			(window as unknown as { pressed: string[] }).pressed = pressed;
			for (const kind of ["pointerdown", "mousedown", "click"])
				under.addEventListener(kind, (event) => {
					event.stopImmediatePropagation();
					pressed.push(kind);
				});
		},
		[x, y],
	);
	return () =>
		page.evaluate(() =>
			(window as unknown as { pressed: string[] }).pressed.splice(0),
		);
};
const ALL = ["pointerdown", "mousedown", "click"];
/** With `page.clock.install({ time: 0 })` before it: the page's time goes on by so much, and else stands still, however slow a machine is. */
const inSteps = async (page: Page) => {
	await page.clock.pauseAt(60_000);
	return async (ms: number) => {
		for (let n = 0; n < ms; n += 50) await page.clock.runFor(50);
	};
};

test("a press that was on its way to a reason answers no request that lies under it", async ({
	page,
}) => {
	await page.clock.install({ time: 0 });
	await open(page, { agent: "needs-you" });
	await expect(page.getByRole("button", { name: /^Deny…/ })).toBeVisible();
	const run = await inSteps(page);
	await paste(page, "Is @RNA-13 or @RNA-13 or @RNA-13 or @RNA-14 so");
	await run(800);
	await expect(left(page)).toHaveCount(4);
	const { x, y } = await goTo(page, 0);
	await run(400);
	await expect(why(page)).toHaveText(`RNA-013?${KEY}`);
	const tip = await why(page).boundingBox();
	if (!tip) throw new Error("nothing is told");
	const at = [x, tip.y + 4] as const;
	const near = tip.y + tip.height + 10;
	// Slowly, and it waits.
	for (let n = 1; n <= 12; n++) {
		await page.mouse.move(x, y + ((near - y) * n) / 12);
		await run(110);
	}
	await expect(why(page)).toBeVisible();
	// Halfway they stop, and it goes just before they press.
	await run(500);
	await expect(why(page)).toHaveCount(0);
	const pressed = await reaches(page, at);
	await page.mouse.click(...at);
	expect(await pressed()).toEqual([]);
	// Beside it a press is a press.
	const view = page.getByRole("switch", { name: /view/ }).last();
	await view.click();
	await expect(view).not.toBeChecked();
	// A press that began too early is on nothing to its end.
	await messageField(page).focus();
	await select(page, "Is @RNA".length);
	await page.keyboard.press("ArrowRight");
	await run(100);
	await expect(why(page)).toBeVisible();
	await page.keyboard.press("Escape");
	await run(100);
	await expect(why(page)).toHaveCount(0);
	await page.mouse.move(...at);
	await page.mouse.down();
	await run(700);
	await page.mouse.up();
	expect(await pressed()).toEqual([]);
	// The next one is a press.
	await page.mouse.click(...at);
	expect(await pressed()).toEqual(ALL);
});

test("nor does one that was on its way to the list, or to a reason that has gone to another name", async ({
	page,
}) => {
	await page.clock.install({ time: 0 });
	await open(page, { agent: "needs-you" });
	await expect(page.getByRole("button", { name: /^Deny…/ })).toBeVisible();
	const run = await inSteps(page);
	const text = "Is @RNA-13 or this and that @RNA-14 so";
	await paste(page, text);
	await run(800);
	await expect(left(page)).toHaveCount(2);
	await goTo(page, 1);
	await run(400);
	await expect(why(page)).toHaveText(`RNA-014?${KEY}`);
	const tip = await why(page).boundingBox();
	const at = [
		(tip?.x ?? 0) + (tip?.width ?? 0) - 8,
		(tip?.y ?? 0) + 4,
	] as const;
	await goTo(page, 0);
	await run(400);
	await expect(why(page)).toHaveText(`RNA-013?${KEY}`);
	const pressed = await reaches(page, at);
	await page.mouse.click(...at);
	expect(await pressed()).toEqual([]);
	await run(600);
	await page.keyboard.press("Alt+ArrowDown");
	await run(100);
	await expect(chosen(page)).toHaveText("RNA-014");
	const all = await list(page).boundingBox();
	expect((all?.y ?? 0) + (all?.height ?? 0)).toBeGreaterThan(at[1]);
	await page.keyboard.press("Enter");
	await run(100);
	await expect(list(page)).toHaveCount(0);
	await page.mouse.click(...at);
	expect(await pressed()).toEqual([]);
	// A row of a list that has come there again is a row.
	await page.keyboard.press("Alt+ArrowDown");
	await run(100);
	await expect(chosen(page)).toHaveText("RNA-013");
	await page.keyboard.press("Escape");
	await run(100);
	await expect(list(page)).toHaveCount(0);
	await page.evaluate(() => {
		// The next key ends it, so the list is asked for without one.
		for (const el of document.querySelectorAll<HTMLElement>(
			'[data-slot="mention-left"]',
		))
			if (el.checkVisibility()) {
				const { x, y } = el.getClientRects()[0];
				const at = { clientX: x + 20, clientY: y + 8, bubbles: true };
				document
					.elementFromPoint(at.clientX, at.clientY)
					?.dispatchEvent(new MouseEvent("click", at));
			}
	});
	await run(100);
	await expect(chosen(page)).toHaveText("RNA-013");
	const first = await rows(page).first().boundingBox();
	await page.mouse.click((first?.x ?? 0) + 40, (first?.y ?? 0) + 10);
	await expect(marks(page).first()).toHaveText("@RNA-013");
	await page.keyboard.press("ControlOrMeta+z");
	await run(100);
	await expect(left(page)).toHaveCount(1);
	// Whoever has gone on writing since means what is there now.
	await page.keyboard.press("Alt+ArrowDown");
	await run(100);
	await expect(list(page)).toBeVisible();
	await page.keyboard.press("Escape");
	await run(100);
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.type("x");
	await run(100);
	await expect(list(page)).toHaveCount(0);
	await page.mouse.click(...at);
	expect(await pressed()).toEqual(ALL);
});

test("a name is mended first where its stretch is too long, and the stretch stays", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @RNA-O2:70-80 so");
	await select(page, "Is @RNA-O".length);
	await page.keyboard.type("1");
	await expect(chosen(page)).toHaveText("RNA-012");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @RNA-012:70-80 so");
	await expect(left(page)).toHaveText(["@RNA-012:70-80"]);
});

test("of the rows for a name that is mended that is chosen whose words stand there furthest", async ({
	page,
}) => {
	await withNames(
		page,
		`const all = ["Sample 1 treated", "Sample 2 treated", "Sample 2 washed"].map((name) => record(name));
		return { found: all.filter(({ name }) => name.startsWith(typed)) };`,
	);
	await open(page);
	await write(page, "Is @Sampl 2 today");
	await select(page, "Is @Sampl".length);
	await page.keyboard.type("e");
	await expect(rows(page)).toHaveCount(3);
	await expect(chosen(page)).toHaveText("Sample 2 treated");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @Sample 2 treated today");
});

test("a press on a reason takes nothing where others have the name that it says", async ({
	page,
}) => {
	await page.clock.install({ time: 0 });
	await withNames(
		page,
		`const in_ = (id) => record("RNA-013", { id, within: "plate", isShared: true });
		if (!isMeant) return { found: [] };
		return typed.startsWith("plate/") ? { found: [], near: [in_("a"), in_("b")] } : { found: [], near: [in_("a")] };`,
	);
	await open(page);
	const run = await inSteps(page);
	await write(page, "Is @plate/RNA-13 or @RNA-13 so");
	await run(1500);
	await expect(left(page)).toHaveCount(2);
	for (const [n, says] of ["plate/RNA-013", "RNA-013"].entries()) {
		await goTo(page, n);
		await run(400);
		await expect(why(page)).toHaveText(`${says}?${KEY}`);
		await why(page).click();
		await run(100);
		await expect(list(page)).toBeVisible();
		await expect(messageField(page)).toHaveValue(
			"Is @plate/RNA-13 or @RNA-13 so",
		);
		await page.keyboard.press("Escape");
		await run(600);
	}
	// The second press of a double one is not for a row of the list that has come there.
	await goTo(page, 1);
	await run(400);
	await expect(why(page)).toBeVisible();
	const tip = await why(page).boundingBox();
	const at = [(tip?.x ?? 0) + 20, (tip?.y ?? 0) + 12] as const;
	await page.mouse.move(...at, { steps: 4 });
	await page.mouse.click(...at);
	await run(100);
	await expect(rows(page).first()).toBeVisible();
	await page.mouse.click(...at);
	await run(200);
	await expect(messageField(page)).toHaveValue(
		"Is @plate/RNA-13 or @RNA-13 so",
	);
	await run(500);
	await rows(page).first().click();
	await expect(messageField(page)).toHaveValue(/ or @(plate\/)?RNA-013 so$/);
});

test("a press that began elsewhere ends where a list has gone, and one that has lost its end holds up no other", async ({
	page,
}) => {
	await page.clock.install({ time: 0 });
	await open(page, { agent: "needs-you" });
	await expect(page.getByRole("button", { name: /^Deny…/ })).toBeVisible();
	const run = await inSteps(page);
	await paste(page, "Is @RNA-13 so");
	await run(800);
	await expect(left(page)).toHaveCount(1);
	await page.keyboard.press("Alt+ArrowDown");
	await run(100);
	await expect(chosen(page)).toHaveText("RNA-013");
	const box = await list(page).boundingBox();
	const deny = await page.getByRole("button", { name: /^Deny…/ }).boundingBox();
	const at = [
		(deny?.x ?? 0) + 40,
		(deny?.y ?? 0) + (deny?.height ?? 0) - 6,
	] as const;
	expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(at[1]);
	await page.evaluate(() => {
		const heard: string[] = [];
		(window as unknown as { heard: string[] }).heard = heard;
		for (const kind of ["pointerdown", "pointerup"])
			document.addEventListener(kind, () => heard.push(kind));
	});
	const heard = () =>
		page.evaluate(() =>
			(window as unknown as { heard: string[] }).heard.splice(0),
		);
	const field = await messageField(page).boundingBox();
	const view = page.getByRole("switch", { name: /view/ }).last();
	await page.keyboard.press("Escape");
	await run(100);
	await page.keyboard.press("Alt+ArrowDown");
	await run(100);
	await expect(chosen(page)).toHaveText("RNA-013");
	await page.mouse.move((field?.x ?? 0) + 200, (field?.y ?? 0) + 10);
	await page.mouse.down();
	await page.keyboard.press("Escape");
	await run(100);
	await expect(list(page)).toHaveCount(0);
	await page.mouse.move(...at);
	await page.mouse.up();
	expect(await heard()).toEqual(["pointerdown", "pointerup"]);
	// Its end is lost, or it is taken back.
	const press = (kind: string, pointerType = "mouse") =>
		page.evaluate(
			([kind, type, x, y]) =>
				document.elementFromPoint(Number(x), Number(y))?.dispatchEvent(
					new PointerEvent(`${kind}`, {
						bubbles: true,
						cancelable: true,
						clientX: Number(x),
						clientY: Number(y),
						pointerType: `${type}`,
						detail: kind === "click" ? 1 : 0,
					}),
				),
			[kind, pointerType, ...at],
		);
	const goes = async () => {
		await messageField(page).focus();
		await page.keyboard.press("Alt+ArrowDown");
		await run(100);
		await expect(list(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await run(100);
		await expect(list(page)).toHaveCount(0);
	};
	await goes();
	await press("pointerdown");
	await run(700);
	await press("pointerdown");
	expect(await heard()).toEqual(["pointerdown"]);
	await goes();
	await press("pointerdown");
	await page.evaluate(() =>
		document.addEventListener("pointerdown", (event) => {
			if (event.button === 2)
				(window as unknown as { heard: string[] }).heard.push("right");
		}),
	);
	await run(700);
	await press("pointerup");
	await run(100);
	await heard();
	await goes();
	await page.mouse.move(...at);
	await page.mouse.down({ button: "right" });
	await page.mouse.up({ button: "right" });
	expect(await heard()).toContain("right");
	await page.keyboard.press("Escape");
	await run(700);
	await goes();
	await press("pointerdown");
	// Another press before that time is over is another press.
	const [x, y] = [(field?.x ?? 0) + 200, (field?.y ?? 0) + 10];
	await page.mouse.move(x, y);
	await page.mouse.click(x, y);
	expect(await heard()).toEqual(["pointerdown", "pointerup"]);
	await goes();
	await press("pointerdown");
	// A key that presses a button does so.
	await view.focus();
	await view.press("Space");
	await expect(view).not.toBeChecked();
	await run(600);
	await press("pointerup");
	await run(100);
	await heard();
	await goes();
	await press("pointerdown");
	await press("pointercancel");
	await run(700);
	await press("pointerup");
	expect(await heard()).toEqual(["pointerup"]);
	// The click of a finger comes later than its end.
	const pressed = await reaches(page, at);
	await goes();
	await press("pointerdown", "touch");
	await run(550);
	await press("pointerup", "touch");
	await run(200);
	await press("click", "touch");
	expect(await pressed()).toEqual([]);
	await run(600);
	await page.mouse.click(...at);
	expect(await pressed()).toEqual(ALL);
});

test("of several that have the name the press on the reason opens their list", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @RNA-1 like @tRNA-contrls/RNA-1 so");
	await expect(left(page)).toHaveCount(2);
	const press = async (n: number, says: string) => {
		const { x, y } = await goTo(page, n);
		await expect(why(page)).toHaveText(`${says}?${KEY}`);
		const box = await why(page).boundingBox();
		await page.mouse.move(x, y - 12, { steps: 4 });
		await page.mouse.click((box?.x ?? 0) + 15, (box?.y ?? 0) + 8);
	};
	await press(0, "RNA-001");
	await expect(rows(page).first()).toContainText("riboswitch-set");
	await expect(rows(page).nth(1)).toContainText("tRNA-controls");
	await expect(messageField(page)).toHaveValue(/^Is @RNA-1 like/);
	await page.keyboard.press("Escape");
	await page.waitForTimeout(600);
	// With the dataset before it there is one.
	await press(1, "tRNA-controls/RNA-001");
	await expect(messageField(page)).toHaveValue(
		"Is @RNA-1 like @tRNA-controls/RNA-001 so",
	);
	await expect(marks(page)).toHaveText(["@tRNA-controls/RNA-001"]);
	// Whoever wrote a dataset has it there again, also where one name would do.
	await messageField(page).fill("");
	await write(page, "Is @riboswich-set/RNA-013 so");
	await expect(left(page)).toHaveCount(1);
	await press(0, "riboswitch-set/RNA-013");
	await expect(messageField(page)).toHaveValue("Is @riboswitch-set/RNA-013 so");
});

test("of two that begin alike the row that is picked takes its own words", async ({
	page,
}) => {
	await withNames(
		page,
		`const all = ["Clone 7 of plate B", "Clone 7 of plate C"].map((name) => record(name));
		return { found: all.filter(({ name }) => name.startsWith(typed)) };`,
	);
	await open(page);
	await paste(page, "Is @Clone 7 of plat C so");
	await expect(left(page)).toHaveText(["@Clone 7"]);
	await page.keyboard.press("Alt+ArrowDown");
	await expect(rows(page)).toHaveText([
		"Clone 7 of plate B",
		"Clone 7 of plate C",
	]);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @Clone 7 of plate C so");
});

test("a wrong name with a stretch that is too long is mended one after the other", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @RNA-12:70-80 so");
	await expect(left(page)).toHaveText(["@RNA-12"]);
	await expect(spoken(page)).toContainText("Did you mean RNA-012?");
	await page.keyboard.press("Alt+ArrowDown");
	await expect(chosen(page)).toHaveText("RNA-012");
	await expect(spoken(page)).toHaveText(
		/^RNA-12: \d+( or more)? to pick from$/,
	);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @RNA-012:70-80 so");
	await expect(left(page)).toHaveText(["@RNA-012:70-80"]);
	await expect(marks(page)).toHaveCount(0);
	await goTo(page, 0);
	await expect(why(page)).toHaveText("“RNA-012” ends at 72");
	// With the stretch right the two go together.
	await messageField(page).fill("");
	await write(page, "Is @RNA-13:2-5 so");
	await expect(left(page)).toHaveText(["@RNA-13:2-5"]);
	await goTo(page, 0);
	await expect(why(page)).toHaveText(`RNA-013:2–5?${KEY}`);
	await why(page).click();
	await expect(marks(page)).toHaveText(["@RNA-013:2–5"]);
	await expect(messageField(page)).toHaveValue("Is @RNA-013:2–5 so");
});

test("a letter that looks like a digit is read as one", async ({ page }) => {
	await open(page);
	await paste(page, "Is @RNA-l2 or @RNA-1O2 so");
	await expect(left(page)).toHaveCount(2);
	for (const [n, its] of ["RNA-012", "RNA-102"].entries()) {
		await goTo(page, n);
		await expect(why(page)).toHaveText(`${its}?${KEY}`);
	}
});

test("what was written in the box under the canvas has its signs in the agent's box too", async ({
	page,
}) => {
	await open(page, { width: 640, height: 512 });
	const at = page.getByRole("group", { name: "Canvas or agent" });
	const field = page.locator('[data-slot="message-field"]:visible');
	await field.click();
	await page.keyboard.type("Is @RNA-13 so");
	const signs = page.locator('[data-slot="mention-left"]:visible');
	await expect(signs).toHaveText(["@RNA-13"]);
	await at.getByRole("button", { name: /^Agent/ }).click();
	await expect(field).toHaveValue("Is @RNA-13 so");
	await expect(field).not.toBeFocused();
	await expect(signs).toHaveText(["@RNA-13"]);
});

for (const [text, sign, its] of [
	[
		"Is @Clone 7 of plat B ok",
		"@Clone 7 of plat B",
		"Is @Clone 7 of plate B ok",
	],
	[
		"Is @Clone 7 of plaet B, ok",
		"@Clone 7 of plaet B",
		"Is @Clone 7 of plate B, ok",
	],
	["Is @Clone 7 of course", "@Clone 7", "Is @Clone 7 of plate B of course"],
	["Is @Clone 7 of plate a", "@Clone 7 of plate", "Is @Clone 7 of plate B a"],
	["Is @Clone 7 plate B has", "@Clone 7 plate B", "Is @Clone 7 of plate B has"],
])
	test(`a correction takes the place of the whole name: ${text}`, async ({
		page,
	}) => {
		await open(page);
		await paste(page, text);
		// The line is under all that goes.
		await expect(left(page)).toHaveText([sign]);
		await page.keyboard.press("Alt+ArrowDown");
		await expect(chosen(page)).toContainText("Clone 7 of plate B");
		await expect(spoken(page)).toHaveText(`${sign.slice(1)}: 1 to pick from`);
		await page.keyboard.press("Enter");
		await expect(messageField(page)).toHaveValue(its);
	});

test("another letter is another thing: it is not said to be meant, and can be picked", async ({
	page,
}) => {
	await open(page);
	await paste(page, "Is @Clone 7 of plate C, or @Clone 7 of plate 2 so");
	await expect(left(page)).toHaveText([
		"@Clone 7 of plate",
		"@Clone 7 of plate",
	]);
	await expect(spoken(page)).toContainText(
		"No Clone 7 of plate C in this project.",
	);
	await goTo(page, 0);
	await expect(why(page)).toHaveText(`Not in this project${KEY}`);
	await why(page).click();
	await expect(chosen(page)).toContainText("Clone 7 of plate B");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue(
		"Is @Clone 7 of plate B C, or @Clone 7 of plate 2 so",
	);
});

test("after two corrections and two undos the next word is written behind", async ({
	page,
}) => {
	await open(page);
	const text = "Is @RNA-13 or @Figrue-1";
	await paste(page, text);
	await expect(left(page)).toHaveCount(2);
	for (const name of ["@Figrue-1", "@RNA-13"]) {
		await select(page, text.indexOf(name) + 3);
		await page.keyboard.press("ArrowRight");
		await page.keyboard.press("Alt+ArrowDown");
		await expect(list(page)).toBeVisible();
		await page.keyboard.press("Enter");
		await expect(list(page)).toHaveCount(0);
	}
	await expect(messageField(page)).toHaveValue("Is @RNA-013 or @Figure-1 ");
	for (const it of ["Is @RNA-13 or @Figure-1 ", text]) {
		await page.keyboard.press("ControlOrMeta+z");
		await expect(messageField(page)).toHaveValue(it);
	}
	await page.keyboard.type("x");
	await expect(messageField(page)).toHaveValue(`${text}x`);
});

test("of a name that is still written whoever listens hears when the writing pauses", async ({
	page,
}) => {
	await page.clock.install();
	await open(page);
	await write(page, "Is @RNA-04");
	await expect(rows(page).first()).toBeVisible();
	await page.clock.pauseAt(new Date(Date.now() + 60_000));
	// In steps: an answer that comes on the way has its own time to wait.
	const goesBy = async (ms: number) => {
		for (let n = 0; n < ms; n += 50) await page.clock.runFor(50);
	};
	for (const letter of "517") {
		await page.keyboard.type(letter);
		await goesBy(400);
	}
	await expect(left(page)).toHaveText(["@RNA-04517"]);
	await expect(spoken(page)).toHaveText("");
	await goesBy(400);
	await expect(spoken(page)).toHaveText("No RNA-04517 in this project");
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
	// An answer can still be on its way, and of several rows Enter takes none then.
	await expect(async () => {
		await page.keyboard.press("Enter");
		await expect(field).toHaveValue("Is @Figure-1 new?", { timeout: 500 });
	}).toPass();
	// An "@" that is put before a word begins a name of its own.
	await select(page, 0, 17);
	await page.keyboard.type("Is loop so?");
	await select(page, 3);
	await page.keyboard.type("@Fig");
	await listed(page, "Figure-2", "Figure-1");
	await expect(async () => {
		await page.keyboard.press("Enter");
		await expect(field).toHaveValue("Is @Figure-2 loop so?", { timeout: 500 });
	}).toPass();
});

test("an Enter behind the last letter of a mend is not for the row that was seen before it", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await write(page, "Is @Figrue-1 new?");
	await select(page, 4, 10);
	await page.keyboard.type("Figur");
	await listed(page, "Figure-1", "Figure-2");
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
	["Is @5'UTR:35-520, so", "“5'UTR” has no 35-520"],
	["Is @Sample 1:35-52, so", null],
	["看@Sample 1 treated:35-52的结构", null],
	["看@tRNA/样本 1:35-52的结构", null],
	["看@Sample 27:35-520的结构", "“Sample 27” has no 35-520"],
	["Is @Sample 27:35-520, so", "“Sample 27” has no 35-520"],
	[
		"Is @Dataset-2/Sample 1 treated:35-520, so",
		"“Sample 1 treated” has no 35-520",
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
	["Is @Probe (2x):5-6 so", 12, "Probe (2)", "Is @a/Probe (2):5-6 so"],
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
	await expect(messageField(page)).toHaveValue(
		"Fold @Clone 7 of plate B of it",
	);
});

test("where a record ends is said of one record, and not where several have the name", async ({
	page,
}) => {
	await open(page);
	await paste(
		page,
		"Are @riboswitch-set/RNA-001:70-72 @riboswitch-set/RNA-001:70-73 @RNA-001:60-90 @RNA-012:90- @RNA-001:90 @RNA-012:90-20 so",
	);
	await expect(marks(page)).toHaveText(["@riboswitch-set/RNA-001:70-72"]);
	await expect(left(page)).toHaveCount(5);
	for (const [n, words] of [
		"“RNA-001” ends at 72",
		"“RNA-001” has no 60-90",
		"“RNA-012” ends at 72",
		"“RNA-001” has no 90",
		"“RNA-012” ends at 72",
	].entries()) {
		await goTo(page, n);
		await expect(why(page)).toHaveText(words);
	}
});

/** Two sets have a Seq-1, and the second is not in the answer to "@seq-1". Many begin like Long-1, and none is called so. One set is called as its record is. */
const ENDS = `
	const long = record("Long-1");
	if (typed === "Seq-1" || typed === "seq-1") return { found: [record("Seq-1", { isShared: true, within: "new" })], more: true };
	if (typed === "new/Seq-1") return { found: [record("Seq-1", { isShared: true, within: "new" })], more: true };
	if (typed === "Phe") return { found: [{ id: "set", kind: "dataset", name: "Phe" }, record("Phe")] };
	return { found: typed === "Long-1" ? [long] : [], more: typed === "Long-1" };`;
const HAS = "return { kind: 'record', state: 'current', length: 1440 };";
for (const [how, text, words, lookUp] of [
	["as it can be written", "@Long-1:35-2000", "“Long-1” ends at 1440", HAS],
	["of a record, not a set", "@Phe:35-2000", "“Phe” ends at 1440", HAS],
	["of none of two", "@seq-1:35-2000", "“Seq-1” has no 35-2000", HAS],
	["of the one in a set", "@new/Seq-1:2000", "“Seq-1” ends at 1440", HAS],
	["not where it has these", "@Long-1:035-052", "“Long-1” has no 035-052", HAS],
	[
		"not where none is known",
		"@Long-1:35-2000",
		"“Long-1” has no 35-2000",
		"throw new Error('nothing answers');",
	],
	[
		"later where that takes long",
		"@Long-1:35-2000",
		"“Long-1” has no 35-2000",
		`await new Promise((go) => { window.tells = go; }); ${HAS}`,
	],
] as const)
	test(`where a record ends is told ${how}`, async ({ page }) => {
		await withNames(page, ENDS, lookUp);
		await open(page);
		await paste(page, `Is ${text} so`);
		await expect(left(page)).toHaveText([text], { timeout: 2000 });
		await goTo(page, 0);
		await expect(why(page)).toHaveText(words);
		if (!lookUp.includes("tells")) return;
		await page.evaluate(() => (window as unknown as { tells(): void }).tells());
		await page.mouse.move(5, 5);
		await expect(why(page)).toHaveCount(0);
		await goTo(page, 0);
		await expect(why(page)).toHaveText("“Long-1” ends at 1440");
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
		`“Clone 7 of plate B” has no 35-520${KEY}`,
		`“Clone 7 of plate C” has no 80-90${KEY}`,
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
	await expect(why(page)).toHaveText("“Clone 7 of plate B” has no 35-520");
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
	await expect(why(page)).toHaveText("“Clone 7 of plate B” ends at 72");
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
		// What was meant by all of it, and not by "RNAA-" alone.
		await expect(rows(page).first()).toHaveText("RNA-212");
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
		`Not in this project${KEY}`,
		`Several things here are called “Fold-1”${KEY}`,
		`Several things here are called “Twin-1”${KEY}`,
		"Not in this project",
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
	await expect(left(page)).toHaveText(["@Clone 7", "@RNA-01"]);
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
	const picked = "Fold @Clone 7 of plate B of it and";
	await expect(field).toHaveValue(`${picked} @RNA-01 so`);
	// Whoever leaves the name has left the list.
	const other = await goTo(page, 0);
	await page.mouse.click(other.x, other.y);
	await expect(rows(page).nth(2)).toHaveText("RNA-010");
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
	const says = "Not in this project";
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
	// Above the box it stays where it is as long as its name can be seen.
	const y = (await why(page).boundingBox())?.y ?? 0;
	await field.evaluate((el) => el.scrollTo(0, 6));
	await page.waitForTimeout(100);
	expect((await why(page).boundingBox())?.y).toBeCloseTo(y);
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
	await expect(spoken(page)).toHaveText("No Jonas-2 in this project");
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
	// Which of them it is for is seen.
	await expect(left(page)).toHaveCount(3);
	await expect(left(page).and(page.locator("[data-on]"))).toHaveText([
		"@RNA-001",
	]);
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
		"Fold @tRNA-controls/RNA-001 like @Clone 7 of plate B of it and @Figre-2",
	);
	await expect(marks(page)).toHaveCount(2);
	// For a name that nothing is like there is nothing to pick: the press is a press.
	await select(page, (await field.inputValue()).length);
	await page.keyboard.press("Backspace");
	await page.keyboard.type("7");
	await expect(left(page)).toHaveText(["@Figre-7"]);
	const slip = await goTo(page, 0);
	await expect(field).not.toHaveCSS("cursor", "pointer");
	await page.mouse.click(slip.x, slip.y);
	await expect(why(page)).toHaveText("Not in this project");
	await expect(list(page)).toHaveCount(0);
});

for (const [written, meant, first, picked] of [
	["@Figre-2", "Figure-2", "Figure-2", "@Figure-2"],
	["@riboswich-set", "riboswitch-set", "riboswitch-set", "@riboswitch-set"],
	[
		"@riboswich-set/RNA-013",
		"riboswitch-set/RNA-013",
		"RNA-013riboswitch-set",
		"@riboswitch-set/RNA-013",
	],
	["@RNA-13", "RNA-013", "RNA-013", "@RNA-013"],
	["@RNA-13:2-5", "RNA-013:2–5", "RNA-013:2–5", "@RNA-013:2–5"],
	["@Figure 1", "Figure-1", "Figure-1", "@Figure-1"],
	["@RNA 012", "RNA-012", "RNA-012", "@RNA-012"],
	["@RNA 012:2-5", "RNA-012:2–5", "RNA-012:2–5", "@RNA-012:2–5"],
	[
		"@Clone 7",
		"Clone 7 of plate B",
		"Clone 7 of plate B",
		"@Clone 7 of plate B",
	],
	["@tRNA-control", "tRNA-controls", "tRNA-controls", "@tRNA-controls"],
	[
		"@tRNA-contrls/RNA-001",
		"tRNA-controls/RNA-001",
		"RNA-001tRNA-controls",
		"@tRNA-controls/RNA-001",
	],
] as const)
	test(`${written} is told and offered what was probably meant`, async ({
		page,
	}) => {
		await open(page);
		await write(page, `Is ${written} new?`);
		await expect(left(page)).toHaveText([written]);
		const { x, y } = await goTo(page, 0);
		await expect(why(page)).toHaveText(`${meant}?${KEY}`);
		await page.mouse.click(x, y);
		await expect(rows(page).first()).toHaveText(first);
		await expect(chosen(page)).toHaveText(first);
		await page.keyboard.press("Enter");
		await expect(messageField(page)).toHaveValue(`Is ${picked} new?`);
		await expect(marks(page)).toHaveText([picked]);
		await expect(left(page)).toHaveCount(0);
	});

test("what was only guessed becomes no reference unless it is picked", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @tRNA-contrls/RNA-001");
	await expect(left(page)).toHaveCount(1);
	// What was meant has been found with the last letter too: before that the key has nothing to open.
	await expect(spoken(page)).toContainText("to choose");
	await page.keyboard.press("Alt+ArrowDown");
	await expect(chosen(page)).toHaveText("RNA-001tRNA-controls");
	await page.keyboard.press("Escape");
	await expect(list(page)).toHaveCount(0);
	await page.waitForTimeout(300);
	await expect(marks(page)).toHaveCount(0);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
	expect(await referred(page)).toEqual([]);
	// Nor where it is pasted behind the "@", or a digit is taken away.
	await page.evaluate(() => window.shellDev?.end("failed"));
	await write(page, "Is @");
	await expect(list(page)).toHaveCount(1);
	await paste(page, "tRNA-contrls/RNA-0133");
	await page.keyboard.press("Backspace");
	await expect(left(page)).toHaveText(["@tRNA-contrls/RNA-013"]);
	await page.waitForTimeout(300);
	await expect(marks(page)).toHaveCount(0);
	await expect(list(page)).toHaveCount(0);
});

test("whoever goes on in the sentence behind a slip loses none of it", async ({
	page,
}) => {
	await open(page);
	const text =
		"Is @RNA-13 like this one here, and what of the others that we saw last week in the same run?";
	await paste(page, text);
	await expect(left(page)).toHaveCount(1);
	await select(page, text.indexOf("this") + 2);
	await page.keyboard.type("x");
	await page.waitForTimeout(400);
	await expect(list(page)).toHaveCount(0);
	const written = text.replace("this", "thxis");
	await expect(messageField(page)).toHaveValue(written);
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("");
	await expect(
		page.locator('[data-slot="person-message"]').last(),
	).toContainText("thxis one here, and what of the others");
});

for (const [text, keys, end] of [
	["Is @RNA-O12 so we go on with it", "Alt+Backspace", "so we go on with it"],
	// "@RNA-O11so" is one word by then.
	["Is @RNA-O12 so we go on with it", "Delete Delete", "we go on with it"],
	["Is @RNA-O12", "Alt+Backspace", ""],
])
	test(`a row pressed before the next answer takes only what is left of the name: ${text}, ${keys}`, async ({
		page,
	}) => {
		await withNames(page);
		await open(page);
		await paste(page, text as string);
		await expect(left(page)).toHaveCount(1);
		await select(page, (text as string).indexOf("12") + 1);
		await page.keyboard.type("1");
		await expect(rows(page).first()).toContainText("RNA-112");
		await held(page, true);
		for (const key of (keys as string).split(" "))
			await page.keyboard.press(key);
		await rows(page).first().click();
		await held(page, false);
		await expect(messageField(page)).toHaveValue(
			`Is @RNA-112 ${end}`.trimEnd() + (end ? "" : " "),
		);
	});

test("with the caret at its end a slip has what was meant", async ({
	page,
}) => {
	await open(page);
	await paste(page, "Is @RNA-O12 so");
	await expect(left(page)).toHaveCount(1);
	await select(page, 11);
	await page.keyboard.press("Alt+ArrowDown");
	await expect(chosen(page)).toHaveText("RNA-012");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Is @RNA-012 so");
});

for (const [typed, more, first, its] of [
	["Is @fig", " and so on", "Figure-2", "Is @Figure-2 and so on"],
	["Is @RNA-01", "2, or so", "RNA-010", "Is @RNA-010, or so"],
	["Is @Clone 7", " of plate", "Clone 7", "Is @Clone 7 of plate B "],
	["Is @Clone", " 7 and so", "Clone 7", "Is @Clone 7 of plate B and so"],
	["Is @Clon", "e 7 of mine", "Clone 7", "Is @Clone 7 of plate B of mine"],
	["Is @Clone", " ran too", "Clone 7", "Is @Clone 7 of plate B ran too"],
	["Is @RNA-13", " like the others", "RNA-013", "Is @RNA-013 like the others"],
	// With a letter taken back first.
	["Is @figu", "< and so on", "Figure-2", "Is @Figure-2 and so on"],
	["Is @RNA-013", "<4, or", "RNA-013", "Is @RNA-013, or"],
	["Is @Clone 7 o", "<and so", "Clone 7", "Is @Clone 7 of plate B and so"],
	["Is @Clone 7 o", "r not", "Clone 7", "Is @Clone 7 of plate B or not"],
	["Is @RNA-012:35", " is it", "RNA-012:35", "Is @RNA-012:35 is it"],
] as const)
	test(`a row that is pressed after they have written on takes none of that: ${typed}${more}`, async ({
		page,
	}) => {
		await withNames(page);
		await open(page);
		await write(page, typed);
		// The one that can be picked: of a stretch the record alone may be there before it.
		await expect(chosen(page)).toContainText(first);
		await held(page, true);
		if (more.startsWith("<")) await page.keyboard.press("Backspace");
		await page.keyboard.type(more.replace("<", ""));
		await rows(page).first().click();
		await held(page, false);
		await expect(messageField(page)).toHaveValue(its);
		// And there they write on.
		await page.keyboard.type("!");
		await expect(messageField(page)).toHaveValue(`${its.trimEnd()}!`);
	});

for (const [name, half, its] of [
	["@tRNA-contrls", "@tRNA-contr", "tRNA-controls"],
	["@Figur 1", "@Figur", "Figure-1"],
] as const)
	test(`a pick takes the name that it was offered for, wherever the caret was put meanwhile: ${name}`, async ({
		page,
	}) => {
		await open(page);
		const text = `Is ${name}, then alpha beta gamma`;
		await paste(page, text);
		await expect(left(page)).toHaveCount(1);
		await select(page, `Is ${half}`.length);
		await page.keyboard.type("x");
		await page.keyboard.press("Backspace");
		await expect(chosen(page)).toHaveText(its);
		// As a program does it that reads the text to somebody: the page hears nothing of it.
		await select(page, text.indexOf("beta") + 1);
		await expect(async () => {
			await page.keyboard.press("Tab");
			await expect(messageField(page)).toHaveValue(
				`Is @${its}, then alpha beta gamma`,
				{ timeout: 500 },
			);
		}).toPass();
	});

test("whoever opened the list from the sentence and writes on there loses none of it", async ({
	page,
}) => {
	await open(page);
	const text = "Is @tRNA-contrls/RNA-001, then alpha beta gamma";
	await paste(page, text);
	await expect(left(page)).toHaveCount(1);
	await page.keyboard.press("Alt+ArrowDown");
	await expect(rows(page).first()).toBeVisible();
	await page.keyboard.type("s");
	await expect(list(page)).toHaveCount(0);
	// In the name the list is there, and where the caret goes on into the sentence it is not.
	await select(page, "Is @tRNA-contr".length);
	await page.keyboard.press("Alt+ArrowDown");
	await expect(rows(page).first()).toBeVisible();
	await select(page, text.indexOf("beta") + 1);
	await page.keyboard.press("ArrowRight");
	await page.waitForTimeout(300);
	await expect(list(page)).toHaveCount(0);
	await page.keyboard.press("Tab");
	await expect(messageField(page)).toHaveValue(`${text}s`);
});

test("the key and Enter at once send nothing, and Escape takes the key back", async ({
	page,
}) => {
	await withNames(page);
	await open(page);
	await write(page, "Is @RNA-13:2-5");
	await expect(left(page)).toHaveCount(1);
	await held(page, true);
	await page.keyboard.press("Alt+ArrowDown");
	await page.keyboard.press("Enter");
	await held(page, false);
	await expect(chosen(page)).toHaveText("RNA-013:2–5");
	await expect(messageField(page)).toHaveValue("Is @RNA-13:2-5");
	await page.keyboard.press("Escape");
	await expect(list(page)).toHaveCount(0);
	await held(page, true);
	await page.keyboard.press("Alt+ArrowDown");
	await page.keyboard.press("Escape");
	await held(page, false);
	await page.waitForTimeout(300);
	await expect(list(page)).toHaveCount(0);
});

for (const how of ["key", "press"])
	test(`the list opens also for what was typed last, by a ${how}`, async ({
		page,
	}) => {
		await open(page);
		await write(page, "Is @RNA-13:2-5");
		await expect(left(page)).toHaveCount(1);
		if (how === "key") await page.keyboard.press("Alt+ArrowDown");
		else {
			const { x, y } = await goTo(page, 0);
			await page.mouse.click(x, y);
		}
		await expect(chosen(page)).toHaveText("RNA-013:2–5");
	});

for (const [before, at, types, picked] of [
	["Is @Figur 1 long?", 9, "e", "Is @Figure-1 long?"],
	["Is @RN 012:2-5 long?", 6, "A", "Is @RNA-012:2–5 long?"],
] as const)
	test(`a pick takes the place of the number that it was meant with: ${before}`, async ({
		page,
	}) => {
		await open(page);
		await write(page, before);
		await select(page, at);
		await page.keyboard.type(types);
		await expect(chosen(page)).toHaveText(/^(Figure-1|RNA-012:2–5)$/);
		await page.keyboard.press("Enter");
		await expect(messageField(page)).toHaveValue(picked);
		await expect(marks(page)).toHaveCount(1);
	});

test("a guess that comes after Enter is shown, and not taken", async ({
	page,
}) => {
	await withNames(
		page,
		`return { found: [], near: isMeant ? [record(typed === "RNA-O12" ? "RNA-012" : "Controls-2")] : [] };`,
	);
	await open(page);
	await write(page, "Is @RNA-O12");
	await expect(left(page)).toHaveCount(1);
	await held(page, true);
	await page.keyboard.press("Alt+ArrowDown");
	await page.keyboard.press("Enter");
	await held(page, false);
	await expect(chosen(page)).toHaveText("RNA-012");
	await expect(messageField(page)).toHaveValue("Is @RNA-O12");
	// So it is while it is typed.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Run @Controls ");
	await page.waitForTimeout(200);
	await held(page, true);
	await page.keyboard.type("2");
	await page.keyboard.press("Enter");
	await held(page, false);
	await page.waitForTimeout(200);
	expect(["Run @Controls 2", ""]).toContain(
		await messageField(page).inputValue(),
	);
	expect((await referred(page)) ?? []).toEqual([]);
});

test("no reason is told before it is known what may have been meant", async ({
	page,
}) => {
	await withNames(
		page,
		`if (isMeant) await new Promise((go) => { (window.meant ??= []).push(go); });
		return { found: [], near: isMeant && typed === "RNA-O12" ? [record("RNA-012")] : [] };`,
	);
	await open(page);
	await write(page, "Is @Jonas 2");
	await page.waitForTimeout(400);
	await expect(left(page)).toHaveCount(0);
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @RNA-O12");
	await expect(left(page)).toHaveCount(1);
	await goTo(page, 0);
	await page.waitForTimeout(500);
	await expect(why(page)).toHaveCount(0);
	await page.evaluate(() => {
		const { meant } = window as unknown as { meant?: (() => void)[] };
		for (const go of meant ?? []) go();
	});
	await expect(why(page)).toHaveText(`RNA-012?${KEY}`);
});

test("what is found without a guess is not taken for all there is", async ({
	page,
}) => {
	await withNames(
		page,
		`return { found: typed === "Loop-AB" ? [record("Loop-ABCD")] : [], more: typed === "Loop-AB",
			near: isMeant && typed === "RNA-13" ? [record("RNA-013")] : [] };`,
	);
	await open(page);
	await paste(page, "Is @RNA-13:90-100 or @RNA-13 or @Loop-AB so");
	await expect(left(page)).toHaveCount(3);
	await goTo(page, 1);
	await expect(why(page)).toHaveText(`RNA-013?${KEY}`);
	// There can be others that begin so.
	await goTo(page, 2);
	await expect(why(page)).toContainText("Not in this project");
});

test("a sentence that goes on behind a name is not looked for at every key", async ({
	page,
}) => {
	await withNames(
		page,
		`(window.asked ??= []).push(typed);
		const its = Array.from({ length: 20 }, (_, n) => record("Clone " + (n + 100)));
		return { found: "Clone 1".startsWith(typed) ? its : [], more: "Clone 1".startsWith(typed) };`,
	);
	// By the clock of the page: a busy machine has pauses of its own between two keys, and in a pause it is looked for.
	await page.clock.install({ time: 0 });
	await open(page);
	const goes = await inSteps(page);
	await write(page, "Is @Clone so");
	await goes(700);
	const before = (await wasAsked(page)).length;
	for (const letter of "onerthanlater") {
		await page.keyboard.type(letter);
		await goes(50);
	}
	await goes(700);
	const looks = (await wasAsked(page)).length - before;
	expect(looks).toBeGreaterThan(0);
	expect(looks).toBeLessThan(4);
});

test("a number behind a name that has none stays in the sentence", async ({
	page,
}) => {
	await withNames(
		page,
		`return { found: [], near: isMeant && typed === "Contrls" ? [record("Controls")] : [] };`,
	);
	await open(page);
	await write(page, "Run @Contrls 2 times with @Jonas 2");
	await expect(left(page)).toHaveText(["@Contrls"]);
	const { x, y } = await goTo(page, 0);
	await page.mouse.click(x, y);
	await listed(page, "Controls");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue(
		"Run @Controls 2 times with @Jonas 2",
	);
	// So it does where the name is mended.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Run @Contls 2 times");
	await expect(left(page)).toHaveCount(0);
	await select(page, "Run @Cont".length);
	await page.keyboard.type("r");
	await expect(chosen(page)).toHaveText("Controls");
	await page.keyboard.press("Enter");
	await expect(messageField(page)).toHaveValue("Run @Controls 2 times");
});

test("the key opens the list for a name from anywhere, and the caret stays where it was", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	await write(page, "Is @RNA-13 like @RNA-14 so");
	await expect(left(page)).toHaveCount(2);
	// The last one before the caret.
	await page.keyboard.press("Alt+ArrowDown");
	await expect(chosen(page)).toHaveText("RNA-014");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @RNA-13 like @RNA-014 so");
	await page.keyboard.type("on");
	await expect(field).toHaveValue("Is @RNA-13 like @RNA-014 soon");
	// Before both it is the next one.
	await select(page, 1);
	await page.keyboard.press("Alt+ArrowDown");
	await expect(chosen(page)).toHaveText("RNA-013");
	await page.keyboard.press("Enter");
	await page.keyboard.type("t");
	await expect(field).toHaveValue("Its @RNA-013 like @RNA-014 soon");
	await expect(left(page)).toHaveCount(0);
	// And the one that the pointer rests on, whose reason names the key.
	await write(page, " @RNA-15 and @RNA-16 or");
	await expect(left(page)).toHaveCount(2);
	await goTo(page, 0);
	await expect(why(page)).toContainText("RNA-015");
	await page.keyboard.press("Alt+ArrowDown");
	await expect(chosen(page)).toHaveText("RNA-015");
	await page.keyboard.press("Escape");
	// Also where the caret is in another one.
	await select(page, (await field.inputValue()).length - 5);
	await goTo(page, 0);
	await expect(why(page)).toContainText("RNA-015");
	await page.keyboard.press("Alt+ArrowDown");
	await expect(chosen(page)).toHaveText("RNA-015");
	await page.keyboard.press("Escape");
	// With no pointer there it is the last before the caret, and not the last of all.
	await page.mouse.move(2, 2);
	await select(page, (await field.inputValue()).indexOf(" and @RNA-16") + 3);
	await page.keyboard.press("Alt+ArrowDown");
	await expect(chosen(page)).toHaveText("RNA-015");
});

test("a reason that names what was meant is reached with the pointer, and takes it", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @RNA-13 new?");
	await expect(left(page)).toHaveCount(1);
	const { x, y } = await goTo(page, 0);
	const tip = await why(page).boundingBox();
	if (!tip) throw new Error("nothing is told");
	// Slowly, and it stays.
	const to = tip.y + tip.height / 2;
	for (let n = 1; n <= 6; n++) {
		await page.mouse.move(x, y + ((to - y) * n) / 6);
		await page.waitForTimeout(60);
	}
	await expect(why(page)).toBeVisible();
	await page.mouse.down();
	await page.mouse.up();
	await expect(messageField(page)).toBeFocused();
	await expect(messageField(page)).toHaveValue("Is @RNA-013 new?");
	await expect(list(page)).toHaveCount(0);
	await expect(why(page)).toHaveCount(0);
});

test("an undo of a pick leaves nothing marked that the next letter would take away", async ({
	page,
}) => {
	await open(page);
	const field = messageField(page);
	await write(page, "Is @RNA-13");
	await expect(rows(page).first()).toHaveText("RNA-013");
	await page.keyboard.press("Enter");
	await expect(field).toHaveValue("Is @RNA-013 ");
	await page.keyboard.press("ControlOrMeta+z");
	await expect(field).toHaveValue("Is @RNA-13");
	await page.keyboard.type("0");
	await expect(field).toHaveValue("Is @RNA-130");
	await expect(marks(page)).toHaveText(["@RNA-130"]);
});

test("a number without its zeros is that number first, and with them the beginning of one", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @RNA-13");
	await expect(rows(page).nth(1)).toHaveText("RNA-130");
	await expect(chosen(page)).toHaveText("RNA-013");
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @RNA-01");
	await expect(chosen(page)).toHaveText("RNA-010");
	await expect(rows(page).last()).toHaveText(/^RNA-001/);
	// So it is without the sign between the parts of a name.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @Figure1");
	await expect(rows(page)).toHaveText(["Figure-1"]);
	// What is only like it is not offered to somebody who writes.
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @RNA-O12");
	await expect(left(page)).toHaveCount(1);
	await expect(list(page)).toHaveCount(0);
	// Whoever asks for it has it, with the caret still behind its last letter.
	await goTo(page, 0);
	await expect(why(page)).toHaveText(`RNA-012?${KEY}`);
	await page.keyboard.press("Alt+ArrowDown");
	await expect(chosen(page)).toHaveText("RNA-012");
	await page.keyboard.press("Escape");
	// Nor to somebody who pastes it behind the "@".
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.type("Is @");
	await expect(list(page)).toHaveCount(1);
	await paste(page, "RNA-O12");
	await expect(left(page)).toHaveCount(1);
	await expect(list(page)).toHaveCount(0);
});

test("the key opens the list also where what was meant is still looked for", async ({
	page,
}) => {
	await withNames(
		page,
		`return isMeant ? { found: [], near: [record("RNA-012")] } : { found: [] };`,
	);
	await open(page);
	await write(page, "Is @RNA-O12");
	await expect(left(page)).toHaveCount(1);
	await held(page, true);
	await page.waitForTimeout(400);
	await page.keyboard.press("Alt+ArrowDown");
	await held(page, false);
	await expect(chosen(page)).toHaveText("RNA-012");
});

test("one position written as a stretch is that position", async ({ page }) => {
	await open(page);
	await write(page, "Is @RNA-012:35-35 paired?");
	await expect(marks(page)).toHaveText(["@RNA-012:35-35"]);
	await expect(left(page)).toHaveCount(0);
});

test("a sign comes also where the person writes on without a pause", async ({
	page,
}) => {
	await page.clock.install({ time: 0 });
	await open(page);
	await page.clock.pauseAt(60_000);
	await messageField(page).focus();
	for (const key of "Is @RNA-001 and more") {
		await page.keyboard.type(key);
		await page.clock.runFor(100);
	}
	await expect(left(page)).toHaveText(["@RNA-001"]);
});

test("whoever goes back to a name that was told hears of it again", async ({
	page,
}) => {
	await open(page);
	await write(page, "Is @RNA-13 so");
	const said = /^Did you mean RNA-013\? .*Arrow to choose\s*$/;
	await expect(spoken(page)).toHaveText(said);
	const before = await spoken(page).textContent();
	for (let n = 0; n < 5; n++) await page.keyboard.press("ArrowLeft");
	await expect.poll(() => spoken(page).textContent()).not.toBe(before);
	await expect(spoken(page)).toHaveText(said);
});

test("like a word that is misspelt, a name without a sign in it is told too", async ({
	page,
}) => {
	await withNames(
		page,
		`return { found: [], near: isMeant && typed === "Contrls" ? [record("Controls")] : [] };`,
	);
	await open(page);
	await write(page, "Ask @Jonas for @Contrls so");
	await expect(left(page)).toHaveText(["@Contrls"]);
	await goTo(page, 0);
	await expect(why(page)).toHaveText(`Controls?${KEY}`);
});

test("another number is never offered", async ({ page }) => {
	await open(page);
	await write(page, "Is @RNA-512 like @Figure-7?");
	await expect(left(page)).toHaveText(["@RNA-512", "@Figure-7"]);
	for (const n of [0, 1]) {
		await goTo(page, n);
		await expect(why(page)).toHaveText("Not in this project");
	}
	// Also where only one begins so: that is listed, and not said to be meant.
	await write(page, " Or @NZ_CP00927");
	await page.keyboard.press("Escape");
	await expect(left(page)).toHaveCount(3);
	await goTo(page, 2);
	await expect(why(page)).toHaveText(`Not in this project${KEY}`);
});

test("what was meant is looked for once a name stands there, and not at every key", async ({
	page,
}) => {
	await withNames(
		page,
		`if (isMeant) (window.asked ??= []).push(typed);
		return { found: typed.length < 9 ? [record("Loop-ABCD")] : [], near: isMeant ? [record("Loop-ABCD")] : [] };`,
	);
	await open(page);
	await write(page, "Is @Loop-AB");
	await listed(page, "Loop-ABCD");
	expect(await wasAsked(page)).toEqual([]);
	await page.keyboard.type("DC so");
	await expect(left(page)).toHaveText(["@Loop-ABDC"]);
	await goTo(page, 0);
	await expect(why(page)).toHaveText(`Loop-ABCD?${KEY}`);
	expect(await wasAsked(page)).toEqual(["Loop-ABDC"]);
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
	await expect(left(page)).toHaveText(["@Clone 41"]);
	await goTo(page, 0);
	await expect(why(page)).toHaveText("Not in this project");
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
		" @RNA-001 is in the first line of this message, and @RNA-900",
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
const withNames = async (
	page: Page,
	find = "return theirs(typed, isMeant);",
	/** What an address leads to. */
	lookUp = "return theirsOf(address);",
) => {
	await routeModule(page, "workspace/dev/names.ts", async (route) => {
		const response = await route.fetch();
		const own = await response.text();
		const as = "export async function lookFor(";
		const of = "export async function lookUp(";
		expect(own).toContain(as);
		expect(own).toContain(of);
		await route.fulfill({
			response,
			body: `${own.replace(as, "async function theirs(").replace(of, "async function theirsOf(")}
				export async function lookUp(address) {
					${lookUp}
				}
				const looks = async (typed, isMeant) => {
					const after = (ms, found) => new Promise((go) => setTimeout(() => go({ found }), ms));
					const record = (name, more) => ({ id: name, kind: "record", name, ...more });
					${find}
				};
				window.names = { isHeld: false, waiting: [] };
				export async function lookFor(typed, isMeant) {
					if (window.names.isHeld) await new Promise((go) => window.names.waiting.push(go));
					return looks(typed, isMeant);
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
