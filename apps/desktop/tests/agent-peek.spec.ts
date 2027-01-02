// The small card of a chip stays by its chip (`PeekCard`), also where what is around the chip moves it without a scroll and
// without anything that holds it being drawn again. And a chip has its card as soon as what it refers to is known (`Referred`).
import { expect, type Locator, type Page, test } from "@playwright/test";
import { field, panel, card as request } from "./live-panel";
import { comesBack, does, holds, open, say } from "./sessions-page";
import { DEV, routeModule } from "./shell-page";

test.use({ baseURL: DEV });

const PROJECT = "isd://3f2a9c1e-7b64-4d08-9e15-c2a7d5f0b816";
const peek = (page: Page) => page.locator("[data-slot=peek-card]");
const persons = (page: Page) =>
	panel(page).locator("[data-slot=person-message] [data-slot=ref-chip]");
const agents = (page: Page) =>
	panel(page).locator("[data-slot=prose-cite] [data-slot=ref-chip]");

/** Writes a message with a reference in it, and sends it. */
async function refersAgain(page: Page) {
	const said = await persons(page).count();
	// Only the name is typed: each letter takes its time on a slow machine, and the name is what the list opens for.
	await field(page).fill("With ");
	await field(page).press("End");
	await field(page).pressSequentially("@RNA-003:3-9");
	// The name is picked from the list.
	await expect(page.getByRole("option", { name: /RNA-003/ })).toBeVisible();
	await field(page).press("Enter");
	await expect(panel(page).locator("[data-slot=mention]")).toHaveCount(1);
	await field(page).press("Enter");
	await expect(persons(page)).toHaveCount(said + 1);
	// Its turn is over: until then the next message is not taken.
	await expect(panel(page).locator("[data-slot=turn-summary]")).toHaveCount(
		said + 1,
	);
}
/** The first such message, in a project with another session beside this one. */
async function refers(page: Page) {
	await open(page, { has: 2, refers: "ready" });
	await refersAgain(page);
}

/** To the chip by the keyboard, from the message box back. */
async function tabsTo(page: Page, chip: Locator) {
	await field(page).focus();
	for (let pressed = 0; pressed < 40; pressed++) {
		await page.keyboard.press("Shift+Tab");
		if (await chip.evaluate((el) => el === document.activeElement)) break;
	}
	await expect(chip).toBeFocused();
}

/** How far the card is from its chip, under it or over it: less than nothing where it lies on it. */
async function apart(chip: Locator, card: Locator) {
	const [a, b] = [await chip.boundingBox(), await card.boundingBox()];
	if (!a || !b) return undefined;
	return Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
}

for (const [whose, chipOf] of [
	["in a message of the person's", persons],
	["in the agent's words", agents],
] as const)
	for (const by of ["a press", "Tab"] as const)
		test(`the card of a chip ${whose}, opened by ${by}, goes along when a line comes above the panel`, async ({
			page,
		}) => {
			await refers(page);
			// The agent says back what it was told, and its words have a chip then.
			await say(page, `See [the region](${PROJECT}/record/RNA-003/region/3-9)`);
			const chip = chipOf(page);
			await expect(chip).toHaveCount(1);
			if (by === "Tab") await tabsTo(page, chip);
			else await chip.click();
			await expect(peek(page)).toBeVisible();
			await expect.poll(() => apart(chip, peek(page))).toBeCloseTo(6, 0);
			const was = await chip.boundingBox();

			// The other session needs the person: all of the panel moves down under the line that says so.
			await does(page, (service) => {
				void service.of("session-1").routes.sendMessage("session-1", {
					message_id: "x1",
					text: "Run touch b.txt",
				});
			});
			await comesBack(page);
			await expect(
				page.locator("[data-slot=other-session-waits]"),
			).toBeVisible();
			expect((await chip.boundingBox())?.y).toBeGreaterThan(was?.y ?? 0);
			await expect.poll(() => apart(chip, peek(page))).toBeCloseTo(6, 0);
		});

test("the card of a chip makes way for a request that grows to where it is", async ({
	page,
}) => {
	await refers(page);
	await say(page, "Run touch a.txt");
	await expect(request(page)).toBeVisible();
	// Nothing more is read of the session meanwhile, so that nothing but the request's growth can move the card.
	await holds(page, "readSession", "session-3");
	await persons(page).click();
	await expect(peek(page)).toBeVisible();
	const at = await peek(page).boundingBox();
	const end = (at?.y ?? 0) + (at?.height ?? 0);
	expect((await request(page).boundingBox())?.y).toBeGreaterThan(end);

	// This stands for whatever makes a request higher with nothing told of the session.
	await request(page)
		.locator("[data-card-body]")
		.evaluate((body) => {
			const more = document.createElement("div");
			more.style.height = "600px";
			body.append(more);
		});
	await expect
		.poll(async () => (await request(page).boundingBox())?.y)
		.toBeLessThan(end);
	await expect
		.poll(async () => {
			const [a, b] = [
				await peek(page).boundingBox(),
				await request(page).boundingBox(),
			];
			if (!a || !b) return undefined;
			return (
				a.x < b.x + b.width &&
				a.x + a.width > b.x &&
				a.y < b.y + b.height &&
				a.y + a.height > b.y
			);
		})
		.toBe(false);
});

test("a chip whose look-up failed gets its card when that of another chip has found the same", async ({
	page,
}) => {
	// The first look-up fails. The next waits until the test lets it go, when nothing else happens any more.
	await routeModule(page, "workspace/dev/names.ts", async (route) => {
		const response = await route.fetch();
		const own = await response.text();
		const as = "export async function lookUp(";
		expect(own).toContain(as);
		await route.fulfill({
			response,
			body: `${own.replace(as, "async function theirs(")}
				let asked = 0;
				export async function lookUp(address) {
					if (asked++ === 0) throw new Error("nothing answers");
					await new Promise((go) => { window.finds = go; });
					return theirs(address);
				}`,
		});
	});
	await refers(page);
	const withCard = panel(page).locator(
		"[data-slot=person-message] button[data-slot=ref-chip]",
	);
	await refersAgain(page);
	await expect(page.locator("[data-turn='2']")).toContainText("Done");
	await expect(withCard).toHaveCount(0);
	await page.waitForFunction(() => "finds" in window);
	await page.evaluate(() => (window as unknown as { finds(): void }).finds());
	await expect(withCard).toHaveCount(2);
});
