// The bars of a viewer (`src/viewers/thumb.ts`), without a page.
import { expect, test } from "@playwright/test";
import { barOf } from "../src/viewers/thumb";

test("a bar says what is in view, and takes it elsewhere", () => {
	// 832 pixels with the room round it, of which the pane shows 432.
	const bar = barOf(400, 1, 800, 432, 16);
	if (!bar) throw new Error("no bar");
	expect(bar.room).toBe(416);
	expect(bar.thumb.length).toBeCloseTo(216, 9);
	expect(bar.thumb.from).toBeCloseTo(100, 9);
	expect(bar.middleAt(bar.thumb.from)).toBeCloseTo(400, 9);
	expect(bar.middleAt(-50)).toBe(200);
	expect(bar.middleAt(9000)).toBe(600);
	expect(barOf(300, 1, 800, 432, 16)?.next(-1)).toBe(200);
	expect(barOf(5000, 1, 10_000, 432, 16)?.next(1)).toBeCloseTo(5388.8, 9);
	expect(barOf(5000, 1, 10_000, 432, 16)?.thumb.length).toBe(24);
	const mark = bar.markOf(0, 800);
	expect(mark.from).toBeCloseTo(8, 9);
	expect(mark.length).toBeCloseTo(400, 9);
	expect(bar.markOf(10, 1).length).toBe(2);
	expect(barOf(400, 0.5, 800, 432, 16)).toBeUndefined();
});
