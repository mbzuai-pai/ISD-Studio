// What people who saw the views for the first time stumbled over: where a press leads, what is outlined before it, and that nothing
// moves or is told twice (docs/design/workspace-interaction.md, section 13).
import { expect, type Locator, type Page, test } from "@playwright/test";
import { DEV } from "./components-page";

test.use({
	baseURL: DEV,
	reducedMotion: "reduce",
	viewport: { width: 1280, height: 824 },
});
// The checks of GitHub draw a model without a graphics card.
test.describe.configure({ timeout: process.env.CI ? 180_000 : 30_000 });

const opens = async (
	page: Page,
	cases: string,
	more = "",
	/** Not where nobody waits for the drawings. */
	isDrawn = true,
) => {
	await page.goto(`/?structure&files=${cases}${more}`);
	if (!isDrawn) return;
	await expect(drawing(page).or(model(page)).first()).toBeVisible();
};
const drawing = (page: Page) =>
	page.getByRole("application", { name: /secondary structure/ });
const model = (page: Page) =>
	page.getByRole("application", { name: /3D model/ });
const readout = (page: Page) => page.locator("[data-slot=readout]");
const selection = (page: Page) => page.locator("[data-slot=selection]");
const outline = (page: Page) => page.locator("[data-slot=drawing-outline]");
const fileOver = (page: Page, view: "2D" | "3D") =>
	page.locator(`[data-view="${view}"] [data-slot=file]`);
const base = (page: Page, position: number) =>
	drawing(page).locator(`circle[data-position="${position}"]`);
const goes = async (page: Page, where: string) => {
	await page.getByRole("button", { name: "Go to…" }).click();
	await page.keyboard.type(where);
	await page.keyboard.press("Enter");
	await expect(page.locator("form")).toHaveCount(0);
};
const boxOf = async (at: Locator) => {
	const box = await at.boundingBox();
	if (!box) throw new Error("it is not there");
	return box;
};
const middleOf = async (at: Locator) => {
	const { x, y, width, height } = await boxOf(at);
	return { x: x + width / 2, y: y + height / 2 };
};

test("what one copy lacks is shown in that copy, and not where another one has it", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	const gap = page.locator("[data-selected]");
	const ends = page.locator("[data-label]", { hasText: "7–8 missing" });
	await expect(ends).toHaveCount(1);
	await expect(gap).toHaveCount(0);
	await fileOver(page, "3D").click();
	await page.getByRole("button", { name: /^Not in chain A: 7–8/ }).click();
	await expect(selection(page)).toHaveText("2 nt of HP-001 (7–8)");
	await expect(gap).toHaveCount(1);
	// How near they are in the other copy is no answer to what this one lacks.
	await page.waitForTimeout(200);
	await expect(page.locator("[data-slot=measured]")).toHaveCount(0);
	await expect(page.locator("[data-slot=note]:not(.sr-only)")).toHaveCount(0);
	// The model is led to the ends between which they would be.
	await page.keyboard.press("0");
	await page.keyboard.press("t");
	await expect(page.locator("[aria-live=polite].sr-only").last()).toHaveText(
		/ the selection in chain A$/,
	);
	// The words in the model do the same.
	await page.keyboard.press("Escape");
	await expect(gap).toHaveCount(0);
	const at = await middleOf(ends);
	await page.mouse.click(at.x, at.y);
	await expect(selection(page)).toHaveText("2 nt of HP-001 (7–8)");
	await expect(gap).toHaveCount(1);
	// Whoever asks for them in the chain that has them is shown them there.
	await goes(page, "B:107-108");
	await expect(gap).toHaveCount(0);
	await expect(readout(page)).toContainText("107–108 in chain B");
	await expect(
		page.locator("[data-slot=note]", { hasText: /^A7 to A8: .* in chain B/ }),
	).toHaveCount(1);
});

test("a view that opens for what was asked for shows it at once, and has the keyboard", async ({
	page,
}) => {
	await page.setViewportSize({ width: 480, height: 972 });
	await opens(page, "ok");
	await expect(model(page)).toHaveCount(0);
	await goes(page, "BNZ");
	await expect(model(page)).toBeFocused();
	await expect(readout(page)).toContainText("BNZ 201 in chain A");
	// So close that the distance can be read, which it is not with all of the model in view.
	const far = page.locator("[data-slot=measured]");
	await expect(far).toHaveText("G1 (C2) 3.4 Å");
	const [at, pane] = [await middleOf(far), await boxOf(model(page))];
	expect(Math.abs(at.x - pane.x - pane.width / 2)).toBeLessThan(
		pane.width * 0.3,
	);
	expect(Math.abs(at.y - pane.y - pane.height / 2)).toBeLessThan(
		pane.height * 0.3,
	);
});

test("the ground between the bases of a pair is the stem's, and what is inside is the loop's", async ({
	page,
}) => {
	await opens(page, "ok");
	const between = async (a: number, b: number) => {
		const [p, q] = [
			await middleOf(base(page, a)),
			await middleOf(base(page, b)),
		];
		await page.mouse.move((p.x + q.x) / 2, (p.y + q.y) / 2);
	};
	await between(5, 10);
	await expect(outline(page)).toHaveAttribute("data-name", "Stem 1");
	await expect(readout(page)).toContainText("Stem 1");
	await between(6, 9);
	await expect(readout(page)).toContainText("Hairpin loop 1");
	// Below the stem there is nothing that a click could take.
	const [p, q] = [
		await middleOf(base(page, 1)),
		await middleOf(base(page, 14)),
	];
	await page.mouse.move((p.x + q.x) / 2, p.y + 60);
	await expect(readout(page)).toHaveText("");
});

test("the line under the views begins at one place, and tells nothing twice", async ({
	page,
}) => {
	await opens(page, "ok");
	await base(page, 3).hover();
	await expect(readout(page)).toContainText("C3 · paired with G12");
	const { x } = await boxOf(readout(page));
	await goes(page, "Hairpin loop 1");
	await expect(selection(page)).toContainText("Hairpin loop 1");
	await base(page, 3).hover();
	await expect(readout(page)).toContainText("C3 · paired with G12");
	const [says, has] = [
		await boxOf(readout(page)),
		await boxOf(selection(page)),
	];
	expect(says.x).toBe(x);
	expect(has.x).toBeGreaterThan(says.x + says.width - 1);
	// The pointer on what is selected finds nothing new.
	const loop = drawing(page).getByText("Hairpin loop 1", { exact: true });
	await loop.hover();
	await expect(readout(page)).toHaveText("");
	// The record has its name over the views: here it is for those who only hear the line.
	await expect(selection(page).locator(".sr-only")).toHaveText(" of HP-001");
});

test("the buttons of the views stay where they are, whatever else is in the header or closed", async ({
	page,
}) => {
	await opens(page, "ok,values");
	const views = page.getByRole("group", { name: "Views" });
	const at = await boxOf(views);
	await page.getByRole("button", { name: /^Colour by/ }).click();
	await page.getByRole("menuitemradio", { name: "Atoms" }).click();
	await expect(
		page.getByRole("button", { name: /^Colour by Atoms/ }),
	).toBeVisible();
	expect(await boxOf(views)).toEqual(at);
	await views.getByRole("button", { name: /^2D/ }).click();
	await expect(drawing(page)).toHaveCount(0);
	expect(await boxOf(views)).toEqual(at);
	await opens(page, "ok");
	expect(await boxOf(views)).toEqual(at);
});

test("the button that leads to the selection stays where it is when something is told beside it", async ({
	page,
}) => {
	await opens(page, "doubts");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	const button = page.getByRole("button", { name: "Go to selection" });
	await goes(page, "Hairpin loop 1");
	const { x, y, height } = await boxOf(button);
	await goes(page, "Stem 1");
	await expect(page.locator("[data-slot=note]:not(.sr-only)")).not.toHaveCount(
		0,
	);
	const now = await boxOf(button);
	expect([now.x, now.y + now.height]).toEqual([x, y + height]);
});

test("which copy it is stands in the corner only where no name in the model tells it", async ({
	page,
}) => {
	await opens(page, "ok");
	await goes(page, "A:103-104");
	await page.getByRole("button", { name: "Go to selection" }).click();
	const corner = page.locator("[data-slot=here]");
	const name = page.locator("[data-label]", { hasText: /^Chain A/ });
	await expect(name.or(corner)).toHaveCount(1);
	await page
		.locator('[data-view="3D"]')
		.getByRole("button", { name: "Labels" })
		.click();
	await expect(name).toHaveCount(0);
	await expect(corner).toHaveText("Chain A");
});

test("the names of the drawing come and go, and nothing else moves", async ({
	page,
}) => {
	await page.setViewportSize({ width: 420, height: 812 });
	await page.goto("/?structure=RNA-001&tracks=none");
	// In a narrow pane there is room for every one of them.
	const all = drawing(page).getByText(/^(Stem|Hairpin loop|Multiloop) \d$/);
	await expect(all).toHaveCount(6);
	const name = drawing(page).getByText("Hairpin loop 1", { exact: true });
	const at = await boxOf(base(page, 1));
	const names = page.getByRole("button", { name: "Labels" });
	await names.click();
	await expect(all).toHaveCount(0);
	await page.waitForTimeout(200);
	expect(await boxOf(base(page, 1))).toEqual(at);
	await names.click();
	await expect(name).toHaveCount(1);
	await page.waitForTimeout(200);
	expect(await boxOf(base(page, 1))).toEqual(at);
	// None is cut at the edge of the pane.
	const [pane, box] = [await boxOf(drawing(page)), await boxOf(name)];
	expect(box.x).toBeGreaterThan(pane.x);
	expect(box.x + box.width).toBeLessThan(pane.x + pane.width);
});

test("the ends of the chain are marked once, and are found by their names all the same", async ({
	page,
}) => {
	await page.goto("/?structure=RNA-001-open");
	await expect(drawing(page).getByText("5′", { exact: true })).toHaveCount(1);
	await expect(drawing(page).getByText("Linker 1")).toHaveCount(1);
	await expect(drawing(page).getByText(/ end$/)).toHaveCount(0);
	await goes(page, "5′ end");
	await expect(selection(page)).toHaveText("5′ end of RNA-001: 1–9, 9 nt");
});

test("what stands where the partner of a base would be is not told as something that touches it", async ({
	page,
}) => {
	await opens(page, "doubts");
	await goes(page, "A:103");
	await expect(readout(page)).toContainText("base A, not C (103) in chain A");
	await expect(readout(page)).not.toContainText("G 112");
	await expect(
		page.locator("[data-slot=note]", { hasText: "G 112" }),
	).toHaveCount(0);
	// In the table, and in what is copied from it, nothing is left out: "none" has to mean none.
	await page.getByRole("button", { name: "Shown as: Ribbon" }).click();
	await page.getByRole("menuitemradio", { name: "Table" }).click();
	await expect(
		page
			.getByRole("row")
			.filter({
				has: page.getByRole("gridcell", { name: "103", exact: true }),
			})
			.first(),
	).toContainText("G 112");
});

test("no colours of the elements stand beside those of values, and they are back with them", async ({
	page,
}) => {
	await opens(page, "ok,values");
	await goes(page, "BNZ");
	await expect(page.locator("[data-slot=measured]")).toHaveCount(1);
	await expect(page.getByText(/^Other atoms/)).toHaveCount(0);
	/** How much of the model has a strong blue, as nitrogen has. */
	const blue = async () => {
		const shot = await model(page).screenshot();
		return page.evaluate(async (bytes) => {
			const image = await createImageBitmap(
				await (await fetch(`data:image/png;base64,${bytes}`)).blob(),
			);
			const flat = new OffscreenCanvas(image.width, image.height);
			const pen = flat.getContext("2d");
			if (!pen) throw new Error("no pen");
			pen.drawImage(image, 0, 0);
			const { data } = pen.getImageData(0, 0, image.width, image.height);
			let n = 0;
			for (let i = 0; i < data.length; i += 4)
				if (data[i + 2] > 140 && data[i + 2] - data[i] > 90) n++;
			return n;
		}, shot.toString("base64"));
	};
	await page.waitForTimeout(300);
	const beside = await blue();
	await page.getByRole("button", { name: /^Colour by/ }).click();
	await page.getByRole("menuitemradio", { name: "Atoms" }).click();
	await page.waitForTimeout(300);
	expect(await blue()).toBeGreaterThan(beside + 50);
});

test("the outline under the pointer is of what a click takes: one base, or all that a name stands for", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	/** How much of the model looks other than before. */
	const outlinedAt = async ({ x, y }: { x: number; y: number }) => {
		await page.mouse.move(2, 2);
		await page.waitForTimeout(300);
		const before = await model(page).screenshot();
		await page.mouse.move(x, y);
		await expect(readout(page)).not.toHaveText("");
		await page.waitForTimeout(300);
		const after = await model(page).screenshot();
		return page.evaluate(
			async (shots) => {
				const [a, b] = await Promise.all(
					shots.map(async (bytes) => {
						const image = await createImageBitmap(
							await (await fetch(`data:image/png;base64,${bytes}`)).blob(),
						);
						const pen = new OffscreenCanvas(
							image.width,
							image.height,
						).getContext("2d");
						if (!pen) throw new Error("no pen");
						pen.drawImage(image, 0, 0);
						return pen.getImageData(0, 0, image.width, image.height).data;
					}),
				);
				let n = 0;
				for (let i = 0; i < a.length; i += 4)
					if (Math.abs(a[i] - b[i]) > 60) n++;
				return n;
			},
			[before.toString("base64"), after.toString("base64")],
		);
	};
	const pane = await boxOf(model(page));
	// The end of the ribbon of chain A, which is its first base.
	const end = await middleOf(
		page.locator("[data-label]", { hasText: "Chain A 5′" }),
	);
	let one = 0;
	for (let up = 20; up < 80 && one === 0; up += 6) {
		await page.mouse.move(end.x - 30, end.y - up);
		await page.waitForTimeout(60);
		if (((await readout(page).textContent()) ?? "").startsWith("G1 "))
			one = await outlinedAt({ x: end.x - 30, y: end.y - up });
	}
	expect(one).toBeGreaterThan(20);
	expect(one).toBeLessThan((pane.width * pane.height) / 100);
	// Its name takes the whole chain.
	expect(await outlinedAt(end)).toBeGreaterThan(2 * one);
});

test("a chain's name tells how much of the record it has, and a modified base has its own sign", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	// A name still finds its place while the model comes.
	await expect(async () => {
		const { x, y } = await middleOf(
			page.locator("[data-label]", { hasText: /^Chain A/ }),
		);
		await page.mouse.move(x, y);
		await expect(readout(page)).toContainText(
			"Chain A · 12 of 14 nt of HP-001",
			{ timeout: 1000 },
		);
	}).toPass();
	await expect(page.locator("[data-label]", { hasText: "Ψ11" })).toHaveCount(2);
});

test("a name that is cut stands whole in what it opens, and one that is not is not written again", async ({
	page,
}) => {
	const told = page.getByRole("dialog", { name: /\.pdb$/ });
	await opens(page, "ok");
	await fileOver(page, "3D").click();
	await expect(told).toContainText("Chains A and B are HP-001.");
	await expect(told).not.toContainText(".pdb");
	// Also for whoever opens it with a key.
	await page.setViewportSize({ width: 700, height: 812 });
	await opens(page, "ok,long");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await fileOver(page, "3D").focus();
	await page.keyboard.press("Enter");
	await expect(told).toContainText(/final_version\.pdb/);
});

test("Go to says what it takes to those who hear it, and only shows why it does nothing", async ({
	page,
}) => {
	await opens(page, "ok");
	await page.getByRole("button", { name: "Go to…" }).click();
	const field = page.locator("form input");
	await expect(field).toHaveAccessibleDescription(/10/);
	await page.waitForTimeout(150);
	await expect(page.locator("form [role=status]")).toHaveText("");
	expect(
		await field.evaluate(
			(one) => one.closest("form")?.querySelector(".sr-only")?.textContent,
		),
	).toContain("A position from 1 to 14");
	await page.keyboard.type("112");
	await page.keyboard.press("Enter");
	await expect(page.locator("form [role=status]")).toHaveText(
		/A:112 and B:112/,
	);
	await expect(field).toHaveValue("112");
	await expect(field).toBeFocused();
});

/** What stands at the foot of the model for those who see it. */
const seenNotes = (page: Page) =>
	page.locator("[data-slot=note]:not(.sr-only)");

test("a distance is written where its number has left the pane, and for the keys, which have nothing to point with", async ({
	page,
}) => {
	await page.goto("/?structure=RNA-001&model=plain");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await goes(page, "20, 45");
	const number = page.locator("[data-slot=measured]", { hasText: "62.1 Å" });
	await expect(number).toBeVisible();
	await expect(seenNotes(page)).toHaveCount(0);
	const told = /^A20 to C45: 62\.1 Å between the nearest atoms, /;
	// A key in the model: between which atoms that is stands there from then on.
	await model(page).focus();
	await page.keyboard.press("ArrowLeft");
	await expect(seenNotes(page)).toHaveText(told);
	// It does not come and go with every move of the pointer, and is gone with what it is about.
	const pane = await boxOf(model(page));
	const aside = async () => {
		await page.mouse.move(pane.x + 9, pane.y + pane.height - 60);
		await page.mouse.move(pane.x + 12, pane.y + pane.height - 60);
	};
	await aside();
	await page.waitForTimeout(200);
	await expect(seenNotes(page)).toHaveText(told);
	await goes(page, "7");
	await goes(page, "20, 45");
	await expect(number).toBeVisible();
	await expect(seenNotes(page)).toHaveCount(0);
	// Closer to one of the two: the line leaves the pane, and its number with it.
	const at = await middleOf(
		page.locator("[data-label]", { hasText: /^A20/ }).first(),
	);
	await page.mouse.move(at.x, at.y);
	for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -240);
	await expect(seenNotes(page)).toHaveText(told);
	for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 240);
	await expect(number).toBeVisible();
	await expect(seenNotes(page)).toHaveCount(0);
});

/** Moves the model as Shift and a drag do, so far. */
const pans = async (page: Page, right: number, down: number) => {
	const { x, y } = await middleOf(model(page));
	await page.mouse.move(x, y);
	await page.keyboard.down("Shift");
	await page.mouse.down();
	await page.mouse.move(x + right, y + down, { steps: 4 });
	await page.mouse.up();
	await page.keyboard.up("Shift");
};
/** How often what stands over the model changes in so many pictures, though nobody does anything. */
const changesIn = (page: Page, pictures: number) =>
	page.locator('[data-view="3D"]').evaluate(async (at, n) => {
		const seen: string[] = [];
		for (let i = 0; i < n; i++) {
			await new Promise((drawn) => requestAnimationFrame(drawn));
			const all = at.querySelectorAll(
				"[data-slot=measured], [data-slot=note], [data-slot=corner] button",
			);
			seen.push(
				[...all]
					.map((one) => {
						const { x, y } = one.getBoundingClientRect();
						return `${one.textContent} ${Math.round(x)} ${Math.round(y)}`;
					})
					.join("; "),
			);
		}
		return seen.filter((one, i) => i > 0 && one !== seen[i - 1]).length;
	}, pictures);
/** It comes to rest, on a slow machine a little later. Two that drive each other away never do. */
const rests = (page: Page, pictures: number, where: string) =>
	expect
		.poll(() => changesIn(page, pictures), { message: where, timeout: 10_000 })
		.toBe(0);
const numbers = (page: Page) => page.locator("[data-slot=measured]");

/** Of the numbers on the lines, those of which a part is outside the pane. */
const cutNumbers = (page: Page) =>
	page.locator('[data-view="3D"]').evaluate((at) => {
		const pane = (
			at.querySelector("canvas") as HTMLElement
		).getBoundingClientRect();
		return [...at.querySelectorAll("[data-slot=measured]")]
			.filter((one) => {
				const { left, right, top, bottom } = one.getBoundingClientRect();
				return (
					left < pane.left - 1 ||
					right > pane.right + 1 ||
					top < pane.top - 1 ||
					bottom > pane.bottom + 1
				);
			})
			.map(({ textContent }) => textContent);
	});

test("the number of a distance and what is written of it in the corner do not drive each other away, in a small pane", async ({
	page,
}) => {
	test.slow();
	await page.setViewportSize({ width: 760, height: 592 });
	await page.goto("/?structure=RNA-001&model=bound");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await goes(page, "21, 45");
	const pane = await boxOf(model(page));
	let folded = 0;
	for (const [right, up] of [
		[300, 40],
		[120, 60],
		[200, 60],
		[300, 60],
		[340, 20],
	]) {
		await goes(page, "7");
		await goes(page, "21, 45");
		await page.mouse.move(pane.x + pane.width - 8, pane.y + 60);
		await page.waitForTimeout(350);
		const on = await middleOf(numbers(page).first());
		await pans(page, pane.x + right - on.x, pane.y + pane.height - up - on.y);
		await page.mouse.move(pane.x + pane.width - 8, pane.y + 70);
		await page.waitForTimeout(400);
		await rests(page, 10, `${right}, ${up}`);
		folded += await page.getByRole("button", { name: "2 notes" }).count();
	}
	// It came to where they did.
	expect(folded).toBeGreaterThan(0);
});

test("nor where the edge of the pane cuts the number, and it goes along its line while there is a place for it", async ({
	page,
}) => {
	test.slow();
	await page.setViewportSize({ width: 1440, height: 1072 });
	await page.goto("/?structure=RNA-001&model=plain");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await goes(page, "3, 60");
	const pane = await boxOf(model(page));
	const { x, y } = await middleOf(model(page));
	/** The height at which a name stands in the pane. */
	const heightOf = async (name: string) =>
		(
			await page
				.locator("[data-label]", { hasText: new RegExp(`^${name}$`) })
				.first()
				.boundingBox({ timeout: 300 })
				.catch(() => null)
		)?.y ?? Number.NaN;
	// The first of the two above the other: only then the number's next place on the line is higher than the one that is cut.
	const isTurned = async () => {
		// On a slow machine the names follow a while after the model, and one that has no room there does not come at all.
		const heights = async () => [await heightOf("G3"), await heightOf("C60")];
		let [before, now] = [[Number.NaN], await heights()];
		const isStill = (n: number) =>
			`${before}` === `${now}` && (n > 10 || !now.some(Number.isNaN));
		for (let n = 0; n < 20 && !isStill(n); n++) {
			await page.waitForTimeout(150);
			[before, now] = [now, await heights()];
		}
		return now[0] < now[1] - 120;
	};
	// Twice round at the most.
	for (let i = 0; i < 28 && !(await isTurned()); i++) {
		await page.mouse.move(x, y - 60);
		await page.mouse.down();
		await page.mouse.move(x, y + 20, { steps: 5 });
		await page.mouse.up();
		await page.waitForTimeout(300);
	}
	expect(await isTurned()).toBe(true);
	await page.mouse.move(x, y);
	for (let i = 0; i < 2; i++) await page.mouse.wheel(0, -300);
	await page.waitForTimeout(400);
	for (let i = 0; i < 2; i++) {
		const on = await middleOf(numbers(page).last());
		await pans(page, pane.x + 380 - on.x, pane.y + pane.height - 44 - on.y);
		await page.waitForTimeout(250);
	}
	await page.mouse.move(x, y);
	await page.keyboard.down("Shift");
	await page.mouse.down();
	const written: boolean[] = [];
	let [cut, before] = [0, 0];
	for (let down = 6; down < 60; down += 3) {
		await page.mouse.move(x, y + down);
		await rests(page, 5, `${down}`);
		written.push((await seenNotes(page).count()) > 0);
		const inSight = await numbers(page).evaluateAll(
			(all, { left, right, top, bottom }) =>
				all.filter((one) => {
					const at = one.getBoundingClientRect();
					return (
						at.left >= left &&
						at.right <= right &&
						at.top >= top &&
						at.bottom <= bottom
					);
				}).length,
			{
				left: pane.x,
				right: pane.x + pane.width,
				top: pane.y,
				bottom: pane.y + pane.height,
			},
		);
		expect(inSight > 0 || written.at(-1), `${down}`).toBe(true);
		const now = (await middleOf(numbers(page).last())).y;
		// The model goes down, and the number up: it took the next place on its line.
		if (now < before - 10) cut++;
		before = now;
	}
	await page.mouse.up();
	await page.keyboard.up("Shift");
	// It was cut on the way, and had another place then: nothing is written while it can be read.
	expect(cut).toBeGreaterThan(0);
	expect(written).toContain(false);
});

test("nor does the name of a chain, which is in the corner while it has no room in the model", async ({
	page,
}) => {
	test.slow();
	await page.setViewportSize({ width: 760, height: 592 });
	for (const [right, down] of [
		[95, 92],
		[90, 92],
		[100, 92],
		[95, 90],
		[95, 94],
	]) {
		await page.goto("/?structure=RNA-001&model=bound");
		await expect(model(page)).toBeVisible({ timeout: 30_000 });
		await goes(page, "21, 22");
		await page.waitForTimeout(400);
		const { x, y } = await middleOf(model(page));
		await page.mouse.move(x, y);
		for (let i = 0; i < 2; i++) {
			await page.mouse.wheel(0, -250);
			await page.waitForTimeout(120);
		}
		await page.waitForTimeout(400);
		await pans(page, right, down);
		const pane = await boxOf(model(page));
		await page.mouse.move(pane.x + 5, pane.y + 40);
		await page.waitForTimeout(600);
		await rests(page, 10, `${right}, ${down}`);
	}
});

test("a number is whole or not there: what the edge of the pane leaves of it would be another one", async ({
	page,
}) => {
	await page.setViewportSize({ width: 1280, height: 892 });
	await page.goto("/?structure=RNA-001&model=plain");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await goes(page, "20, 45");
	await expect(numbers(page)).toHaveText(["62.1 Å"]);
	const told = /^A20 to C45: 62\.1 Å between the nearest atoms, /;
	const { x, y } = await middleOf(model(page));
	const pane = await boxOf(model(page));
	await page.mouse.move(x, y);
	for (let i = 0; i < 2; i++) await page.mouse.wheel(0, -300);
	await page.waitForTimeout(400);
	await page.keyboard.down("Shift");
	await page.mouse.down();
	const were = { there: 0, gone: 0 };
	for (let right = 0; right < pane.width; right += 20) {
		await page.mouse.move(x + right, y);
		await changesIn(page, 4);
		expect(await cutNumbers(page), `${right}`).toEqual([]);
		const isThere = (await numbers(page).count()) > 0;
		were[isThere ? "there" : "gone"]++;
		// Either it can be read on its line, or it is written.
		if (isThere) await expect(seenNotes(page)).toHaveCount(0);
		else await expect(seenNotes(page)).toHaveText(told);
	}
	await page.mouse.up();
	await page.keyboard.up("Shift");
	expect(were.there).toBeGreaterThan(5);
	expect(were.gone).toBeGreaterThan(2);
});

test("the number of a distance lies on no button and on no other words, wherever the model is moved", async ({
	page,
}) => {
	await page.goto("/?structure=RNA-001&model=plain");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await goes(page, "20, 45");
	await expect(numbers(page)).toHaveCount(1);
	const pane = await boxOf(model(page));
	const inModel = page.locator('[data-view="3D"]');
	const others = inModel
		.locator("[data-slot=here], [data-slot=note]:not(.sr-only)")
		.or(inModel.getByRole("button", { name: "Go to selection" }));
	/** How far the number is from the nearest of them; below 0 it lies on it. */
	const away = async () => {
		const [one] = await Promise.all((await numbers(page).all()).map(boxOf));
		const all = await Promise.all((await others.all()).map(boxOf));
		return one
			? Math.min(
					...all.map(({ x, y, width, height }) =>
						Math.max(
							x - one.x - one.width,
							one.x - x - width,
							y - one.y - one.height,
							one.y - y - height,
						),
					),
				)
			: Number.POSITIVE_INFINITY;
	};
	const ways: number[] = [];
	for (const right of [70, 150, 60])
		for (const up of [48, 34, 26, 18]) {
			if ((await numbers(page).count()) === 0) break;
			const on = await middleOf(numbers(page).first());
			await pans(page, pane.x + right - on.x, pane.y + pane.height - up - on.y);
			await page.waitForTimeout(250);
			ways.push(await away());
			const isThere = (await numbers(page).count()) > 0;
			expect(isThere || (await seenNotes(page).count()) > 0).toBe(true);
		}
	expect(Math.min(...ways)).toBeGreaterThanOrEqual(0);
	// It came close enough to have lain on one.
	expect(Math.min(...ways)).toBeLessThan(20);
});

test("what was asked for is written where only what touches it has its number in the pane", async ({
	page,
}) => {
	await page.goto("/?structure=RNA-001&model=bound");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await goes(page, "BNZ 201, 45");
	await expect(
		page.locator("[data-slot=measured]", { hasText: "76.0 Å" }),
	).toBeVisible();
	await expect(seenNotes(page)).toHaveCount(0);
	const at = await middleOf(
		page.locator("[data-label]", { hasText: /^BNZ/ }).first(),
	);
	await page.mouse.move(at.x, at.y);
	for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -240);
	await expect(
		page.locator("[data-slot=measured]", { hasText: /3\.\d Å$/ }).first(),
	).toBeVisible();
	await expect(seenNotes(page)).toHaveText(/ to BNZ 201: 76\.0 Å between /);
});

test("the pointer at rest is told of what lies under it now, and with the keys of nothing", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	const name = page.locator("[data-label]", { hasText: "Chain B 5′" });
	const over = page.locator("[data-over]");
	// One notch: the name goes to another place only a little after the model has come to rest.
	const first = page.locator("[data-label]", { hasText: "Chain A 5′" });
	const start = await middleOf(first);
	await page.mouse.move(start.x, start.y);
	await expect(over).toHaveText("Chain A 5′");
	await page.mouse.wheel(0, 200);
	await page.waitForTimeout(700);
	const { x, y, width, height } = await boxOf(first);
	const isStill =
		start.x > x && start.x < x + width && start.y > y && start.y < y + height;
	await expect(over).toHaveText(isStill ? ["Chain A 5′"] : []);
	expect(
		((await readout(page).textContent()) ?? "").includes("Chain A 5′"),
	).toBe(false);
	await page.mouse.wheel(0, -200);
	await page.waitForTimeout(400);
	const at = await middleOf(name);
	await page.mouse.move(at.x, at.y);
	await expect(readout(page)).toContainText("Chain B");
	await expect(over).toHaveText("Chain B 5′");
	for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -480);
	// The name has gone on with what it names.
	await expect
		.poll(async () => Math.abs((await middleOf(name)).x - at.x))
		.toBeGreaterThan(20);
	await expect(over).toHaveCount(0);
	await expect(readout(page)).not.toContainText("14 nt");
	// The other way round it comes to lie under the pointer.
	for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 480);
	await expect(over).toHaveText("Chain B 5′");
	await model(page).focus();
	await page.keyboard.press("ArrowRight");
	await expect(over).toHaveCount(0);
	await expect(readout(page)).not.toContainText("Chain B 5′");
});

test("whoever is on the name of a file stays on it when that has been read, or was not", async ({
	page,
}) => {
	for (const [cases, isDrawn] of [
		["slow", true],
		["slow,missing2d", false],
	] as const) {
		for (const isOpen of [false, true]) {
			await page.goto(`/?structure&files=${cases}`);
			const file = fileOver(page, "2D");
			await file.focus();
			if (isOpen) await page.keyboard.press("Enter");
			await expect(page.getByRole("dialog")).toHaveCount(isOpen ? 1 : 0);
			const again = page.getByRole("button", { name: "Read it again" });
			await expect(isDrawn ? drawing(page) : again).toBeAttached();
			if (isOpen && isDrawn) {
				await expect(page.getByRole("dialog")).toBeFocused();
				await page.keyboard.press("Escape");
			}
			// Where it was not read its name leads nowhere: what helps is there.
			await expect(isDrawn ? file : again).toBeFocused();
		}
	}
});

test("whoever is on the name of a file is on it again when another version of the file comes", async ({
	page,
}) => {
	await opens(page, "ok");
	const file = fileOver(page, "3D");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await file.focus();
	await page.evaluate(() => {
		history.pushState(null, "", "/?structure&files=gone");
		dispatchEvent(new PopStateEvent("popstate"));
	});
	await expect(file).toHaveAccessibleName(/other version/);
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await expect(file).toBeFocused();
});

test("the list of a file that was not read does not open again by itself", async ({
	page,
}) => {
	await opens(page, "slow,once2d,no3d", "", false);
	await fileOver(page, "2D").click();
	const list = page.getByRole("dialog");
	await expect(list).toBeVisible();
	const again = page.getByRole("button", { name: "Read it again" });
	await expect(again).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(again).toHaveCount(0);
	await expect(list).toHaveCount(0);
	await expect(drawing(page)).toBeFocused();
	await expect(list).toHaveCount(0);
});

test("a molecule that is asked for by its name has no outline of the pointer afterwards", async ({
	page,
}) => {
	await page.goto("/?structure=RNA-001&model=bound");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	const at = await middleOf(
		page.locator("[data-label]", { hasText: /^Chain P$/ }),
	);
	await page.mouse.dblclick(at.x, at.y);
	await expect(readout(page)).toContainText("Chain P");
	await expect(page.locator("[data-over]")).toHaveCount(0);
});

test("the notes of a small pane take a key once, and are gone with the button that they were behind", async ({
	page,
}) => {
	await page.setViewportSize({ width: 760, height: 592 });
	await opens(page, "doubts,apart");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await goes(page, "1-14");
	const all = page.getByRole("button", { name: /\d notes$/ });
	await all.focus();
	await page.keyboard.press("Enter");
	const list = page.getByRole("dialog", { name: "Notes" });
	await expect(list).toBeFocused();
	const was = await selection(page).textContent();
	await page.keyboard.press("Enter");
	await expect(list).toBeVisible();
	expect(await selection(page).textContent()).toBe(was);
	// With more room they stand over the model, and the keyboard is in it.
	await page.setViewportSize({ width: 1300, height: 1072 });
	await expect(list).toHaveCount(0);
	await expect(model(page)).toBeFocused();
	await page.setViewportSize({ width: 760, height: 592 });
	await expect(all).toBeVisible();
	await page.waitForTimeout(150);
	await expect(list).toHaveCount(0);
	// With the pointer no cursor of the keyboard comes.
	await all.click();
	await list.getByRole("button").first().click();
	await expect(list).toHaveCount(0);
	await expect(page.locator("[data-slot=drawing-cursor]")).toHaveCount(0);
});

test("the model is not turned to what the person has left while it was read", async ({
	page,
}) => {
	/** From where it is seen at first, and after Go to and what else was done while it was still being read. */
	const seenAfter = async (does: () => Promise<void>) => {
		await opens(page, "slow");
		await expect(drawing(page)).toBeVisible();
		await does();
		await expect(model(page)).toBeVisible({ timeout: 30_000 });
		await page.waitForTimeout(600);
		return Promise.all(
			["Chain A 5′", "Chain B 5′"].map(async (text) => {
				const { x, y } = await middleOf(
					page.locator("[data-label]", { hasText: text }),
				);
				return [Math.round(x), Math.round(y)];
			}),
		);
	};
	const atFirst = await seenAfter(async () => {
		await base(page, 2).click();
	});
	expect(
		await seenAfter(async () => {
			await goes(page, "9");
			await base(page, 2).click();
		}),
	).toEqual(atFirst);
});

test("a view that has what was asked for opens and has the keyboard, also beside the other one", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	await drawing(page).focus();
	await goes(page, "BNZ");
	await expect(model(page)).toBeFocused();
	// Two bases in two copies are apart only in the model.
	await page.setViewportSize({ width: 480, height: 972 });
	await opens(page, "ok");
	await expect(model(page)).toHaveCount(0);
	await goes(page, "A:101, B:110");
	await expect(model(page)).toBeFocused();
	await expect(page.locator("[data-slot=measured]")).toHaveCount(1);
	// A base of one copy is in the drawing as well: what is looked at stays.
	await opens(page, "ok");
	await goes(page, "B:110");
	await expect(drawing(page)).toBeFocused();
	await expect(model(page)).toHaveCount(0);
});

test("asked for while the model is closed it is not turned to later, but for what is asked for then", async ({
	page,
}) => {
	await opens(page, "ok");
	await expect(model(page)).toBeVisible({ timeout: 30_000 });
	const name = page.locator("[data-label]", { hasText: "Chain A 5′" });
	const views = page.getByRole("group", { name: "Views" });
	const three = views.getByRole("button", { name: "3D" });
	/** Closed and opened again: that begins from where it is seen at first. */
	const opensAgain = async (between: () => Promise<void>) => {
		await three.click();
		await expect(model(page)).toHaveCount(0);
		await between();
		await three.click();
		await expect(name).toBeVisible();
		await page.waitForTimeout(600);
		const { x, y } = await middleOf(name);
		return [Math.round(x), Math.round(y)];
	};
	const atFirst = await opensAgain(async () => {});
	expect(await opensAgain(() => goes(page, "9"))).toEqual(atFirst);
});

test("a button of the model that cannot go on is greyed", async ({ page }) => {
	await opens(page, "ok");
	const view = page.locator('[data-view="3D"]');
	const larger = view.getByRole("button", { name: "Zoom in" });
	const smaller = view.getByRole("button", { name: "Zoom out" });
	await expect(larger).not.toHaveAttribute("aria-disabled");
	await expect(async () => {
		await larger.click();
		await expect(larger).toHaveAttribute("aria-disabled", "true", {
			timeout: 100,
		});
	}).toPass();
	await smaller.click();
	await expect(larger).not.toHaveAttribute("aria-disabled");
	await expect(async () => {
		await smaller.click();
		await expect(smaller).toHaveAttribute("aria-disabled", "true", {
			timeout: 100,
		});
	}).toPass();
});

test("what the colours mean and why nothing happens is told to those who hear it", async ({
	page,
}) => {
	await opens(page, "ok,no3d,values");
	await expect(drawing(page)).toHaveAccessibleDescription(
		/Coloured by [^.]+, from -?[\d.]+ to -?[\d.]+\./,
	);
	await opens(page, "ok,values");
	await expect(model(page)).toHaveAccessibleDescription(
		/Coloured by [^.]+, from -?[\d.]+ to -?[\d.]+\./,
	);
	const views = page.getByRole("group", { name: "Views" });
	await views.getByRole("button", { name: "2D" }).click();
	await expect(drawing(page)).toHaveCount(0);
	// Where there is no height for more than one of them, that one stays.
	await page.setViewportSize({ width: 1280, height: 420 });
	const three = views.getByRole("button", { name: "3D" });
	await three.click();
	await three.click();
	await expect(three).toHaveAttribute("aria-pressed", "true");
	await expect(page.locator("[aria-live=polite].sr-only").last()).toHaveText(
		"One view stays open",
	);
	await expect(readout(page)).not.toContainText("One view");
});
