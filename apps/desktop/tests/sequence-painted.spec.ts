// The letters, the brackets and the frame that are painted stand where the file has them: what the pen was told is listened to.
import { expect, test } from "@playwright/test";
import { DEV } from "./components-page";

test.use({ baseURL: DEV, viewport: { width: 1120, height: 560 } });
test("the letter that is painted in a place is the one that the file has there, and the frame is round those that are taken", async ({
	page,
}) => {
	await page.addInitScript(() => {
		const told: { text: string; x: number; y: number }[] = [];
		Object.assign(window, { told });
		const own = CanvasRenderingContext2D.prototype;
		const { fillText } = own;
		own.fillText = function (text: string, x: number, y: number) {
			told.push({ text, x, y });
			return fillText.call(this, text, x, y);
		};
	});
	await page.goto("/?sequence=folded");
	const grid = page.getByRole("grid");
	await expect(grid).toBeVisible();
	await page.evaluate(() => document.fonts.ready);
	await grid.focus();
	for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
	await page.evaluate(
		() => void (window as never as { told: unknown[] }).told.splice(0),
	);
	for (let i = 0; i < 9; i++) await page.keyboard.press("Shift+ArrowRight");
	await page.waitForTimeout(200);
	const told = await page.evaluate(
		() =>
			(window as never as { told: { text: string; x: number; y: number }[] })
				.told,
	);
	const rows = new Map<number, Map<number, string>>();
	for (const { text, x, y } of told)
		rows.set(y, (rows.get(y) ?? new Map()).set(x, text));
	const [letters, brackets] = [...rows]
		.sort(([a], [b]) => a - b)
		.map(([, row]) => [...row].sort(([a], [b]) => a - b));
	const cell = letters[1][0] - letters[0][0];
	expect(
		letters
			.slice(0, 3)
			.map(([, text]) => text)
			.join(""),
	).toBe("GGA");
	expect(
		brackets
			.slice(0, 5)
			.map(([, text]) => text)
			.join(""),
	).toBe("...((");
	// Each bracket stands under its letter.
	expect(brackets[0][0]).toBe(letters[0][0]);
	const frame = await page
		.locator("[data-slot=letters-taken] path")
		.getAttribute("d");
	const [left, right] = [/^M([\d.-]+)/, /H([\d.-]+)/].map((of) =>
		Number(frame?.match(of)?.[1]),
	);
	expect(left).toBeCloseTo(3 * cell - 0.75, 1);
	expect(right).toBeCloseTo(13 * cell + 0.75, 1);
});
